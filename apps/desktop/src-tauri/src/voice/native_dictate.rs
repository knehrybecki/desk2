//! Native subscription dictation via background CLI PTYs & Codex subscription STT:
//! - Claude Code (hold-to-talk via Anthropic native STT over user's Claude.ai subscription,
//!   with Polish language setting, trusted workspace discovery, and multi-account `~/.claude*` support)
//! - Antigravity CLI (`/voice dictate`, Google native ASR over user's Google subscription)
//! - Codex (`POST {chatgpt_base_url}/transcribe` over user's ChatGPT/Codex OAuth subscription —
//!   the exact native transcription endpoint built into Codex 0.177.1, with proactive OAuth
//!   token refresh via `codex app-server` `account/read`, multi-account `CODEX_HOME` support,
//!   real CoreAudio metering, and ZERO billable Codex LLM turns)
//!
//! Zero API keys and zero custom AI rewrite layer: text comes verbatim from the provider's
//! own dictation engine and is emitted on standard `voice://state`, `voice://partial`,
//! `voice://level`, and `voice://final` events.

use super::{MicOwner, Which};
use super::transcription_flow::{AudioFrame, CaptureGate};
use super::vad::{Block, N as VAD_BLOCK_N, Vad};
use base64::Engine as _;
use cpal::traits::StreamTrait;
use portable_pty::{Child, MasterPty, PtySize, native_pty_system};
use serde_json::{Value, json};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    Arc, Condvar, Mutex, Weak,
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const PTY_ROWS: usize = 36;
const PTY_COLS: usize = 120;
const WARM_IDLE_TTL: Duration = Duration::from_secs(300);
const CLAUDE_ENV_CACHE_TTL: Duration = Duration::from_secs(120);
const CODEX_ENV_CACHE_TTL: Duration = Duration::from_secs(120);
const CODEX_DEFAULT_CHATGPT_BASE_URL: &str = "https://chatgpt.com/backend-api";
const CODEX_FEDRAMP_CHATGPT_BASE_URL: &str = "https://gov.chatgpt.com/backend-api";
const CODEX_TRANSCRIBE_TIMEOUT: Duration = Duration::from_secs(25);
const CODEX_TRANSCRIBE_MAX_RESPONSE_BYTES: usize = 65_536;
const CODEX_MAX_RECORDING_SECS: usize = 120;
/// As long as Desk's window waits after the last word of a dictation that shows them (`liveMic.ts`).
const SENTENCE_PAUSE_MS: usize = 1500;
const CODEX_USER_AGENT: &str = "codex-cli/0.177.1";
// Claude Code push-to-talk state machine (`mode: "hold"`):
// - warmup requires 5 spaces with <= 120ms gap between consecutive spaces
// - active hold release timer is 200ms after the last Space event
// Sending a single Space every 40ms cleanly satisfies both (3x-5x margin) and mimics macOS key-repeat.
pub(super) const CLAUDE_HOLD_PULSE: Duration = Duration::from_millis(40);
// Claude Code trust dialog has an initial input-refusal debounce window; wait past it before answering.
pub(super) const CLAUDE_TRUST_ACCEPT_DELAY: Duration = Duration::from_millis(650);
const CLAUDE_VOICE_SETTINGS_JSON: &str =
    r#"{"language":"polish","voiceEnabled":true,"voice":{"enabled":true,"mode":"hold","autoSubmit":false},"prefersReducedMotion":true}"#;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum NativeDictateProvider {
    Claude,
    Antigravity,
    Codex,
}

impl NativeDictateProvider {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "claude" => Some(Self::Claude),
            "antigravity" | "agy" | "gemini" => Some(Self::Antigravity),
            "codex" => Some(Self::Codex),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Antigravity => "antigravity",
            Self::Codex => "codex",
        }
    }
}

struct ActiveCapture {
    id: u64,
    owner: Option<MicOwner>,
    held: bool,
    hold_id: Option<u64>,
    stop_tx: mpsc::Sender<StopCmd>,
    cancelled: Arc<AtomicBool>,
    done: Arc<AtomicBool>,
}

enum StopCmd {
    Finish,
    Cancel,
}

struct SharedPtyState {
    screen: VtScreen,
    event_log: String,
    rx_bytes_since_poll: usize,
    log_path: PathBuf,
}

struct WarmPty {
    provider: NativeDictateProvider,
    env_key: Vec<(String, String)>,
    child: Box<dyn Child + Send + Sync>,
    master: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    shared: Arc<Mutex<SharedPtyState>>,
    rx_stop: Arc<AtomicBool>,
    prompt_ready: Arc<AtomicBool>,
    warming_up: Arc<AtomicBool>,
    recording_active: Arc<AtomicBool>,
    processing_active: Arc<AtomicBool>,
    trust_seen_at: Arc<Mutex<Option<Instant>>>,
    exited: Arc<AtomicBool>,
    last_used: Instant,
}

impl WarmPty {
    fn is_alive(&mut self) -> bool {
        if self.exited.load(Ordering::Acquire) {
            return false;
        }
        matches!(self.child.try_wait(), Ok(None))
    }

    fn exit_code(&mut self) -> Option<u32> {
        match self.child.try_wait() {
            Ok(Some(status)) => {
                self.exited.store(true, Ordering::Release);
                Some(status.exit_code())
            }
            _ => None,
        }
    }

    fn write_bytes(&self, bytes: &[u8]) -> bool {
        if let Ok(mut w) = self.writer.lock() {
            let ok = w.write_all(bytes).is_ok() && w.flush().is_ok();
            return ok;
        }
        false
    }

    fn snapshot(&self) -> (String, String, usize) {
        let mut st = self.shared.lock().unwrap_or_else(|e| e.into_inner());
        let bytes = st.rx_bytes_since_poll;
        st.rx_bytes_since_poll = 0;
        (st.screen.text(), st.event_log.clone(), bytes)
    }

    fn clear_event_log(&self) {
        let mut st = self.shared.lock().unwrap_or_else(|e| e.into_inner());
        st.event_log.clear();
        st.rx_bytes_since_poll = 0;
    }

    fn shutdown(mut self) {
        let _ = self.write_bytes(b"\x1b\x15\x03");
        self.rx_stop.store(true, Ordering::Release);
        thread::sleep(Duration::from_millis(80));
        drop(self.writer);
        drop(self.master);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct NativeDictateHub {
    active: Mutex<Option<ActiveCapture>>,
    /// The `cancelled` of every dictation that has not come to its end: the
    /// microphone may be off already while the words are still on their way.
    running: Mutex<Vec<Weak<AtomicBool>>>,
    warm: Arc<Mutex<Option<WarmPty>>>,
    claude_env_cache: Mutex<Option<(Instant, Vec<(String, String)>)>>,
    codex_env_cache: Mutex<Option<(Instant, Vec<(String, String)>)>>,
    reaper_shutdown: Arc<(Mutex<bool>, Condvar)>,
    reaper_started: AtomicBool,
}

impl Default for NativeDictateHub {
    fn default() -> Self {
        Self {
            active: Mutex::new(None),
            running: Mutex::default(),
            warm: Arc::new(Mutex::new(None)),
            claude_env_cache: Mutex::new(None),
            codex_env_cache: Mutex::new(None),
            reaper_shutdown: Arc::new((Mutex::new(false), Condvar::new())),
            reaper_started: AtomicBool::new(false),
        }
    }
}

impl Drop for NativeDictateHub {
    fn drop(&mut self) {
        {
            let (lock, cv) = &*self.reaper_shutdown;
            *lock.lock().unwrap_or_else(|e| e.into_inner()) = true;
            cv.notify_all();
        }
        if let Some(pty) = self.warm.lock().unwrap_or_else(|e| e.into_inner()).take() {
            pty.shutdown();
        }
    }
}

impl NativeDictateHub {
    pub fn is_active(&self) -> bool {
        self.active.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    fn remember(&self, cancelled: &Arc<AtomicBool>) {
        let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
        running.retain(|one| one.strong_count() > 0);
        running.push(Arc::downgrade(cancelled));
    }

    fn cancel_all(&self) {
        for one in self.running.lock().unwrap_or_else(|e| e.into_inner()).drain(..) {
            if let Some(cancelled) = one.upgrade() {
                cancelled.store(true, Ordering::Release);
            }
        }
    }

    fn take(&self, which: Which) -> Option<ActiveCapture> {
        self.active.lock().unwrap_or_else(|e| e.into_inner()).take_if(|a| which.is(a.id, a.owner, a.held))
    }

    fn ensure_reaper(&self) {
        if self
            .reaper_started
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
        let warm = self.warm.clone();
        let shutdown = self.reaper_shutdown.clone();
        let _ = thread::Builder::new()
            .name("voice-dictate-reaper".into())
            .spawn(move || {
                let (lock, cv) = &*shutdown;
                let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                while !*guard {
                    let (g, _) = cv
                        .wait_timeout(guard, Duration::from_secs(60))
                        .unwrap_or_else(|e| e.into_inner());
                    guard = g;
                    if *guard {
                        break;
                    }
                    let stale = {
                        let mut w = warm.lock().unwrap_or_else(|e| e.into_inner());
                        let expired = w.as_mut().is_some_and(|p| {
                            p.last_used.elapsed() >= WARM_IDLE_TTL || !p.is_alive()
                        });
                        if expired { w.take() } else { None }
                    };
                    if let Some(pty) = stale {
                        pty.shutdown();
                    }
                }
            });
    }

    fn take_warm(&self, provider: NativeDictateProvider, env_key: &[(String, String)]) -> Option<WarmPty> {
        let candidate = self.warm.lock().unwrap_or_else(|e| e.into_inner()).take()?;
        let mut pty = candidate;
        if pty.provider == provider
            && pty.env_key == env_key
            && pty.last_used.elapsed() < WARM_IDLE_TTL
            && pty.prompt_ready.load(Ordering::Acquire)
            && pty.is_alive()
        {
            Some(pty)
        } else {
            thread::Builder::new()
                .name("voice-dictate-cleanup".into())
                .spawn(move || pty.shutdown())
                .ok();
            None
        }
    }

    fn park_warm(&self, mut pty: WarmPty) {
        if !pty.prompt_ready.load(Ordering::Acquire) || !pty.is_alive() {
            pty.shutdown();
            return;
        }
        pty.last_used = Instant::now();
        pty.clear_event_log();
        self.ensure_reaper();
        let replaced = {
            let mut guard = self.warm.lock().unwrap_or_else(|e| e.into_inner());
            guard.replace(pty)
        };
        if let Some(old) = replaced {
            old.shutdown();
        }
    }

    fn shutdown_warm(&self) {
        let old = self.warm.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(pty) = old {
            pty.shutdown();
        }
    }

    fn invalidate_claude_env_cache(&self) {
        *self.claude_env_cache.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    fn cached_claude_env(&self) -> Vec<(String, String)> {
        {
            let guard = self.claude_env_cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((at, env)) = guard.as_ref()
                && at.elapsed() < CLAUDE_ENV_CACHE_TTL
            {
                return env.clone();
            }
        }
        let fresh = best_claude_env();
        *self.claude_env_cache.lock().unwrap_or_else(|e| e.into_inner()) =
            Some((Instant::now(), fresh.clone()));
        fresh
    }

    fn invalidate_codex_env_cache(&self) {
        *self.codex_env_cache.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    fn transcription_env(&self, call_account: Option<&[(String, String)]>) -> Vec<(String, String)> {
        // Calls must use the exact subscription verified by the call probe. Only
        // standalone dictation can pick a different subscription based on quota.
        if let Some(selected) = call_account {
            return selected.to_vec();
        }
        {
            let guard = self.codex_env_cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((at, env)) = guard.as_ref()
                && at.elapsed() < CODEX_ENV_CACHE_TTL
            {
                return env.clone();
            }
        }
        let fresh = best_codex_env();
        *self.codex_env_cache.lock().unwrap_or_else(|e| e.into_inner()) =
            Some((Instant::now(), fresh.clone()));
        fresh
    }
}

/// Resolve saved dictation provider from `layout-desk2.json` when caller did not specify one
/// (e.g., global `Fn` hold triggered from native shortcuts).
pub fn saved_provider() -> Option<NativeDictateProvider> {
    let layout_path = crate::layout::desk2_path(&crate::env::support_dir());
    let layout = crate::layout::load(&layout_path);
    chosen_provider(&layout.dictation_provider)
}

/// Local TinyASR is the default when no cloud dictation provider was chosen manually.
fn chosen_provider(saved: &str) -> Option<NativeDictateProvider> {
    if saved.trim().is_empty() {
        return None;
    }
    NativeDictateProvider::parse(saved)
}

fn find_provider_bin(provider: NativeDictateProvider) -> Option<PathBuf> {
    match provider {
        NativeDictateProvider::Claude => {
            crate::agents::which(crate::env::claude_bin()).or_else(|| crate::agents::which("claude"))
        }
        NativeDictateProvider::Antigravity => crate::agents::which("agy"),
        NativeDictateProvider::Codex => crate::agents::which("codex"),
    }
}

fn looks_like_claude_config_dir(path: &Path) -> bool {
    [".claude.json", ".credentials.json", "settings.json", "projects"]
        .iter()
        .any(|m| path.join(m).exists())
}

/// Live calls cannot wait for accounts::usage: on a cache miss it makes one
/// synchronous HTTP request per account (up to ten seconds each). Desk's
/// regular quota polling already records readings and immediate refusals.
pub(super) fn live_claude_env() -> Vec<(String, String)> {
    let support = crate::env::support_dir();
    let home = crate::env::home();
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let samples = crate::usage::history::read(&support, now).unwrap_or_default();
    let spent = crate::spent::current(&support);
    choose_claude_env(&support, &home, |id| {
        if spent.iter().any(|s| s.agent == "claude" && s.account == id && s.model.is_none()) {
            return Some(100.0);
        }
        ["5h", "7d"].into_iter().filter_map(|label| {
            samples.iter().rev().find(|s| s.agent == "claude" && s.account_id == id && s.group.is_none() && s.label == label)
                .filter(|s| s.resets_at > now && now.saturating_sub(s.recorded_at) <= 3600)
                .map(|s| s.used_percent)
        }).reduce(f64::max)
    })
}

/// Pick the best Claude.ai subscription account environment, skipping API-key accounts
/// (Claude Code voice requires a Claude.ai OAuth subscription) and preferring accounts
/// that are not rate-limited (including auto-discovered `~/.claude-*` folders like `~/.claude-firma2`).
pub(super) fn best_claude_env() -> Vec<(String, String)> {
    let support = crate::env::support_dir();
    let home = crate::env::home();
    let state_dir = support.join("state");
    let usage = crate::accounts::usage(&support, &home, &state_dir, &["claude".into()]);
    choose_claude_env(&support, &home, |id| {
        usage.iter().find(|u| u.account_id == id)
            .and_then(|u| u.windows.iter().map(|w| w.used_percent).reduce(f64::max))
    })
}

fn choose_claude_env(support: &Path, home: &Path, usage: impl Fn(&str) -> Option<f64>) -> Vec<(String, String)> {
    let accounts = crate::accounts::list(support, home);

    let mut best_id: Option<String> = None;
    let mut best_pct = f64::INFINITY;
    for acc in accounts
        .iter()
        .filter(|a| a.agent == "claude" && a.api_provider.is_none())
    {
        let max_pct = usage(&acc.id)
            // When usage is unknown, slightly prefer the user's chosen default account.
            .unwrap_or(if acc.is_default { 49.0 } else { 50.0 });
        if max_pct < best_pct {
            best_pct = max_pct;
            best_id = Some(acc.id.clone());
        }
    }

    // If configured accounts look exhausted (>= 98%), probe secondary ~/.claude-* folders directly.
    if best_pct >= 98.0
        && let Ok(entries) = fs::read_dir(&home)
    {
        let mut dirs: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_dir()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with(".claude-") && n.len() > ".claude-".len())
                    && looks_like_claude_config_dir(p)
            })
            .collect();
        dirs.sort();
        if let Some(dir) = dirs.into_iter().next() {
            return vec![("CLAUDE_CONFIG_DIR".into(), dir.display().to_string())];
        }
    }

    if let Some(id) = best_id
        && let Ok(env) = crate::accounts::env_for(support, home, "claude", Some(&id))
    {
        return env;
    }

    vec![]
}

/// Pick the best Codex ChatGPT subscription account environment, skipping API-key accounts
/// (Codex native `/transcribe` requires a ChatGPT OAuth subscription) and preferring accounts
/// that are not rate-limited.
pub(super) fn best_codex_env() -> Vec<(String, String)> {
    let support = crate::env::support_dir();
    let home = crate::env::home();
    let state_dir = support.join("state");
    let usage = crate::accounts::usage(&support, &home, &state_dir, &["codex".into()]);
    let accounts = crate::accounts::list(&support, &home);

    let mut best_id: Option<String> = None;
    let mut best_pct = f64::INFINITY;
    for acc in accounts
        .iter()
        .filter(|a| a.agent == "codex" && a.api_provider.is_none())
    {
        let max_pct = usage
            .iter()
            .find(|u| u.account_id == acc.id)
            .and_then(|u| {
                u.windows
                    .iter()
                    .map(|w| w.used_percent)
                    .fold(None, |a: Option<f64>, b| Some(a.map_or(b, |x| x.max(b))))
            })
            .unwrap_or(if acc.is_default { 49.0 } else { 50.0 });
        if max_pct < best_pct {
            best_pct = max_pct;
            best_id = Some(acc.id.clone());
        }
    }

    if let Some(id) = best_id
        && let Ok(env) = crate::accounts::env_for(&support, &home, "codex", Some(&id))
    {
        return env;
    }

    vec![]
}

pub(crate) fn codex_home_dir(home: &Path, codex_env: &[(String, String)]) -> PathBuf {
    if let Some((_, dir)) = codex_env.iter().find(|(k, _)| k == "CODEX_HOME")
        && !dir.trim().is_empty()
    {
        return PathBuf::from(dir);
    }
    if let Some(dir) = std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    home.join(".codex")
}

fn dedicated_dictate_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        PathBuf::from("/private/tmp/desk-voice-dictate")
    }
    #[cfg(not(target_os = "macos"))]
    {
        std::env::temp_dir().join("desk-voice-dictate")
    }
}

fn claude_state_json_path(home: &Path, claude_env: &[(String, String)]) -> PathBuf {
    if let Some((_, dir)) = claude_env.iter().find(|(k, _)| k == "CLAUDE_CONFIG_DIR")
        && !dir.trim().is_empty()
    {
        return PathBuf::from(dir).join(".claude.json");
    }
    home.join(".claude.json")
}

fn is_dedicated_dictate_path(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n == "desk-voice-dictate")
}

fn is_macos_tcc_root(path: &Path, home: &Path) -> bool {
    if path == home {
        return true;
    }
    ["Documents", "Desktop", "Downloads", "Library", "Pictures", "Movies", "Music"]
        .iter()
        .any(|name| path == home.join(name))
}

fn is_under_tmp(path: &Path) -> bool {
    let s = path.to_string_lossy();
    s.starts_with("/private/tmp/") || s.starts_with("/tmp/")
}

/// Resolve a working directory for Claude Code that is already trusted in `.claude.json`
/// (`projects.<path>.hasTrustDialogAccepted == true`) so Claude boots straight to the prompt
/// without hitting the interactive `Trust this folder?` gate.
pub(crate) fn resolve_claude_work_dir_from_json(
    state_json: Option<&str>,
    home: &Path,
    dedicated: &Path,
) -> PathBuf {
    if let Some(raw) = state_json
        && let Ok(val) = serde_json::from_str::<Value>(raw)
        && let Some(projects) = val.get("projects").and_then(Value::as_object)
    {
        let mut candidates: Vec<PathBuf> = Vec::new();
        for (key, entry) in projects {
            if entry.get("hasTrustDialogAccepted").and_then(Value::as_bool) != Some(true) {
                continue;
            }
            let path = PathBuf::from(key);
            if is_dedicated_dictate_path(&path) {
                let _ = fs::create_dir_all(&path);
                if path.is_dir() {
                    return path;
                }
            }
            if path.is_dir() {
                candidates.push(path);
            }
        }
        if !candidates.is_empty() {
            candidates.sort_by(|a, b| {
                let rank = |p: &Path| -> (u8, usize, String) {
                    // A home that itself lies in /tmp (tests on Linux) does not make its folders temporary.
                    let tier = if is_under_tmp(p) && !p.starts_with(home) {
                        0
                    } else if !is_macos_tcc_root(p, home) && !p.join(".git").exists() {
                        1
                    } else if !is_macos_tcc_root(p, home) {
                        2
                    } else {
                        3
                    };
                    (tier, p.as_os_str().len(), p.display().to_string())
                };
                rank(a).cmp(&rank(b))
            });
            return candidates.remove(0);
        }
    }
    let _ = fs::create_dir_all(dedicated);
    dedicated.to_path_buf()
}

fn resolve_work_dir(
    provider: NativeDictateProvider,
    home: &Path,
    claude_env: &[(String, String)],
) -> PathBuf {
    let dedicated = dedicated_dictate_dir();
    match provider {
        NativeDictateProvider::Antigravity | NativeDictateProvider::Codex => {
            let _ = fs::create_dir_all(&dedicated);
            dedicated
        }
        NativeDictateProvider::Claude => {
            let state_path = claude_state_json_path(home, claude_env);
            let raw = fs::read_to_string(&state_path).ok();
            resolve_claude_work_dir_from_json(raw.as_deref(), home, &dedicated)
        }
    }
}

fn cancel_active_only(app: &AppHandle) {
    let entry = {
        let Some(hub) = app.try_state::<NativeDictateHub>() else {
            return;
        };
        let mut guard = hub.active.lock().unwrap_or_else(|e| e.into_inner());
        guard.take()
    };
    if let Some(active) = entry {
        active.cancelled.store(true, Ordering::Release);
        let _ = active.stop_tx.send(StopCmd::Cancel);
        super::listening(
            app,
            false,
            active.held,
            Some(active.id),
            active.owner,
            active.hold_id,
        );
        let deadline = Instant::now() + Duration::from_millis(500);
        while !active.done.load(Ordering::Acquire) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(15));
        }
    }
}

pub fn start(
    app: &AppHandle,
    provider: NativeDictateProvider,
    capture_id: u64,
    owner: Option<MicOwner>,
    held: bool,
    hold_id: Option<u64>,
) -> Result<(), String> {
    let bin = find_provider_bin(provider).ok_or_else(|| {
        format!(
            "CLI {} nie jest zainstalowane — przełączam na lokalny Whisper.",
            provider.as_str()
        )
    })?;

    // Stop any previous active capture cleanly while preserving a healthy warm PTY.
    cancel_active_only(app);

    let (stop_tx, stop_rx) = mpsc::channel::<StopCmd>();
    let cancelled = Arc::new(AtomicBool::new(false));
    let done = Arc::new(AtomicBool::new(false));

    {
        let hub = app.state::<NativeDictateHub>();
        hub.remember(&cancelled);
        *hub.active.lock().unwrap_or_else(|e| e.into_inner()) = Some(ActiveCapture {
            id: capture_id,
            owner,
            held,
            hold_id,
            stop_tx,
            cancelled: cancelled.clone(),
            done: done.clone(),
        });
    }

    let handle = app.clone();
    let thread_done = done.clone();
    let thread_cancelled = cancelled.clone();
    thread::Builder::new()
        .name(format!("voice-dictate-{}", provider.as_str()))
        .spawn(move || {
            let outcome = run_native_dictation(
                &handle,
                provider,
                bin,
                capture_id,
                owner,
                held,
                hold_id,
                stop_rx,
                thread_cancelled.clone(),
            );
            thread_done.store(true, Ordering::Release);

            let no_words = matches!(outcome, CaptureOutcome::NoWords);
            match outcome {
                CaptureOutcome::Done | CaptureOutcome::NoWords => {
                    let still_same = clear_active_if_matches(&handle, capture_id);
                    if still_same {
                        super::listening(&handle, false, held, Some(capture_id), owner, hold_id);
                    }
                    // The microphone of a task for the screen waits for the sentence.
                    if no_words
                        && owner.is_some_and(MicOwner::ends_by_silence)
                        && !thread_cancelled.load(Ordering::Acquire)
                    {
                        crate::freefall::emit_ui(
                            &handle,
                            "voice://final",
                            json!({ "text": "", "language": "pl", "durationMs": 0, "captureId": capture_id, "owner": owner }),
                        );
                    }
                    // Whoever held the key has all the words now, or learns that there are none.
                    if owner == Some(MicOwner::Hold) && !thread_cancelled.load(Ordering::Acquire) {
                        crate::freefall::emit_ui(
                            &handle,
                            "voice://final",
                            json!({ "text": "", "language": "pl", "durationMs": 0, "captureId": capture_id, "owner": owner, "holdId": hold_id, "last": true }),
                        );
                    }
                }
                CaptureOutcome::FallbackToLocal(reason) => {
                    // Never secretly switch to local Whisper when the user selected a native
                    // subscription provider in Settings — surface the real provider error cleanly.
                    let still_same = clear_active_if_matches(&handle, capture_id);
                    if still_same {
                        super::listening(&handle, false, held, Some(capture_id), owner, hold_id);
                    }
                    if !thread_cancelled.load(Ordering::Acquire) {
                        emit_dictate_error(&handle, &reason, owner, capture_id);
                    }
                }
                CaptureOutcome::Failed(err) => {
                    let still_same = clear_active_if_matches(&handle, capture_id);
                    if still_same {
                        super::listening(&handle, false, held, Some(capture_id), owner, hold_id);
                    }
                    if !thread_cancelled.load(Ordering::Acquire) {
                        emit_dictate_error(&handle, &err, owner, capture_id);
                    }
                }
            }
        })
        .map_err(|e| e.to_string())?;

    Ok(())
}

enum CaptureOutcome {
    Done,
    /// Codex: it has ended, and there is no sentence.
    NoWords,
    FallbackToLocal(String),
    Failed(String),
}

fn clear_active_if_matches(app: &AppHandle, capture_id: u64) -> bool {
    let Some(hub) = app.try_state::<NativeDictateHub>() else {
        return false;
    };
    let mut guard = hub.active.lock().unwrap_or_else(|e| e.into_inner());
    if guard.as_ref().is_some_and(|a| a.id == capture_id) {
        *guard = None;
        true
    } else {
        false
    }
}

fn emit_dictate_error(app: &AppHandle, message: &str, owner: Option<MicOwner>, capture_id: u64) {
    crate::freefall::emit_ui(
        app,
        "voice://error",
        json!({
            "kind": super::trouble(message, super::mic::is_denied()),
            "message": message,
            "owner": owner,
            "captureId": capture_id,
        }),
    );
}

pub(super) fn stop(app: &AppHandle, which: Which) -> bool {
    let Some(active) = app.state::<NativeDictateHub>().take(which) else {
        return false;
    };
    super::listening(
        app,
        false,
        active.held,
        Some(active.id),
        active.owner,
        active.hold_id,
    );
    let _ = active.stop_tx.send(StopCmd::Finish);
    true
}

/// Like `cancel`, and what is still being written down comes to nobody either.
pub fn forget(app: &AppHandle) {
    if let Some(hub) = app.try_state::<NativeDictateHub>() {
        hub.cancel_all();
    }
    cancel(app);
}

pub fn cancel(app: &AppHandle) {
    cancel_active_only(app);
    if let Some(hub) = app.try_state::<NativeDictateHub>() {
        hub.shutdown_warm();
    }
}

// ---------------------------------------------------------------------------
// Minimal 2D VT100/xterm virtual terminal screen for clean TUI scraping
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
enum ParseState {
    Normal,
    Esc,
    Csi(Vec<u8>),
    Osc { esc: bool },
    Dcs { esc: bool },
    Charset,
}

#[derive(Clone, Debug)]
pub(crate) struct VtScreen {
    rows: usize,
    cols: usize,
    cells: Vec<Vec<char>>,
    row: usize,
    col: usize,
    saved_row: usize,
    saved_col: usize,
    pending_wrap: bool,
    state: ParseState,
    utf8_buf: Vec<u8>,
}

impl VtScreen {
    pub(crate) fn new(rows: usize, cols: usize) -> Self {
        Self {
            rows: rows.max(1),
            cols: cols.max(1),
            cells: vec![vec![' '; cols.max(1)]; rows.max(1)],
            row: 0,
            col: 0,
            saved_row: 0,
            saved_col: 0,
            pending_wrap: false,
            state: ParseState::Normal,
            utf8_buf: Vec::with_capacity(4),
        }
    }

    pub(crate) fn cursor_pos_1based(&self) -> (usize, usize) {
        (self.row + 1, self.col + 1)
    }

    /// Feed raw PTY bytes into the virtual screen and return clean readable text chunks
    /// (preserving spaces from CSI CUF `\x1b[nC` and line breaks from CUP/CUD/newlines)
    /// for event/error detection and logging.
    pub(crate) fn feed(&mut self, bytes: &[u8]) -> String {
        let mut stream = String::with_capacity(bytes.len());
        for &b in bytes {
            self.feed_byte(b, &mut stream);
        }
        stream
    }

    fn feed_byte(&mut self, b: u8, stream: &mut String) {
        let state = std::mem::replace(&mut self.state, ParseState::Normal);
        match state {
            ParseState::Normal => {
                if !self.utf8_buf.is_empty() && (b & 0xc0) != 0x80 {
                    // Interrupted incomplete UTF-8 sequence; discard stale prefix.
                    self.utf8_buf.clear();
                }
                match b {
                    0x1b => {
                        self.state = ParseState::Esc;
                    }
                    b'\r' => {
                        self.col = 0;
                        self.pending_wrap = false;
                        stream.push('\r');
                    }
                    b'\n' | 0x0b | 0x0c => {
                        self.line_feed();
                        stream.push('\n');
                    }
                    0x08 => {
                        self.pending_wrap = false;
                        self.col = self.col.saturating_sub(1);
                    }
                    b'\t' => {
                        self.pending_wrap = false;
                        self.col = (((self.col / 8) + 1) * 8).min(self.cols - 1);
                        stream.push(' ');
                    }
                    0x00..=0x1f | 0x7f => {}
                    0x20..=0x7e => {
                        let ch = b as char;
                        self.put_char(ch);
                        stream.push(ch);
                    }
                    _ => {
                        self.utf8_buf.push(b);
                        let expected = utf8_seq_len(self.utf8_buf[0]);
                        if expected == 0 {
                            self.utf8_buf.clear();
                        } else if self.utf8_buf.len() >= expected {
                            let decoded = std::str::from_utf8(&self.utf8_buf)
                                .ok()
                                .and_then(|s| s.chars().next());
                            self.utf8_buf.clear();
                            if let Some(ch) = decoded {
                                self.put_char(ch);
                                stream.push(ch);
                            }
                        }
                    }
                }
            }
            ParseState::Esc => match b {
                b'[' => {
                    self.state = ParseState::Csi(Vec::with_capacity(16));
                }
                b']' => {
                    self.state = ParseState::Osc { esc: false };
                }
                b'P' | b'_' | b'^' => {
                    self.state = ParseState::Dcs { esc: false };
                }
                b'(' | b')' | b'*' | b'+' => {
                    self.state = ParseState::Charset;
                }
                b'7' => {
                    self.saved_row = self.row;
                    self.saved_col = self.col;
                }
                b'8' => {
                    self.row = self.saved_row.min(self.rows - 1);
                    self.col = self.saved_col.min(self.cols - 1);
                    self.pending_wrap = false;
                }
                b'D' => {
                    self.line_feed();
                    stream.push('\n');
                }
                b'E' => {
                    self.col = 0;
                    self.line_feed();
                    stream.push('\n');
                }
                b'M' => {
                    self.row = self.row.saturating_sub(1);
                    self.pending_wrap = false;
                }
                b'c' => {
                    self.clear_all();
                    self.row = 0;
                    self.col = 0;
                    self.pending_wrap = false;
                }
                _ => {}
            },
            ParseState::Charset => {
                // Consume 1 designator byte and return to Normal.
            }
            ParseState::Csi(mut params) => {
                if (0x40..=0x7e).contains(&b) {
                    self.apply_csi(&params, b, stream);
                } else {
                    if params.len() < 64 {
                        params.push(b);
                    }
                    self.state = ParseState::Csi(params);
                }
            }
            ParseState::Osc { esc } => {
                if b == 0x07 || (esc && b == b'\\') {
                    // Terminated OSC.
                } else {
                    self.state = ParseState::Osc { esc: b == 0x1b };
                }
            }
            ParseState::Dcs { esc } => {
                if esc && b == b'\\' {
                    // Terminated DCS/APC/PM.
                } else {
                    self.state = ParseState::Dcs { esc: b == 0x1b };
                }
            }
        }
    }

    fn apply_csi(&mut self, params: &[u8], cmd: u8, stream: &mut String) {
        let is_private = params.first() == Some(&b'?');
        let num_bytes = if is_private { &params[1..] } else { params };
        let nums = parse_csi_nums(num_bytes);
        let p1 = nums.first().copied().unwrap_or(0);
        let p2 = nums.get(1).copied().unwrap_or(0);
        let n1 = p1.max(1);

        if is_private {
            if (cmd == b'h' || cmd == b'l') && nums.iter().any(|&v| v == 1049 || v == 1047 || v == 47) {
                self.clear_all();
                self.row = 0;
                self.col = 0;
                self.pending_wrap = false;
                stream.push('\n');
            }
            return;
        }

        match cmd {
            b'A' => {
                self.row = self.row.saturating_sub(n1);
                self.pending_wrap = false;
            }
            b'B' => {
                self.row = (self.row + n1).min(self.rows - 1);
                self.pending_wrap = false;
                stream.push('\n');
            }
            b'C' => {
                // Cursor Forward: terminals/Ink frequently emit `\x1b[1C` instead of literal spaces!
                self.col = (self.col + n1).min(self.cols - 1);
                self.pending_wrap = false;
                for _ in 0..n1.min(8) {
                    stream.push(' ');
                }
            }
            b'D' => {
                self.col = self.col.saturating_sub(n1);
                self.pending_wrap = false;
            }
            b'E' => {
                self.row = (self.row + n1).min(self.rows - 1);
                self.col = 0;
                self.pending_wrap = false;
                stream.push('\n');
            }
            b'F' => {
                self.row = self.row.saturating_sub(n1);
                self.col = 0;
                self.pending_wrap = false;
                stream.push('\n');
            }
            b'G' | b'`' => {
                let target = n1.saturating_sub(1).min(self.cols - 1);
                if target > self.col && !stream.ends_with(' ') && !stream.ends_with('\n') {
                    stream.push(' ');
                }
                self.col = target;
                self.pending_wrap = false;
            }
            b'H' | b'f' => {
                let new_row = n1.saturating_sub(1).min(self.rows - 1);
                let new_col = p2.max(1).saturating_sub(1).min(self.cols - 1);
                if new_row != self.row {
                    stream.push('\n');
                } else if new_col > self.col && !stream.ends_with(' ') && !stream.ends_with('\n') {
                    stream.push(' ');
                }
                self.row = new_row;
                self.col = new_col;
                self.pending_wrap = false;
            }
            b'd' => {
                let new_row = n1.saturating_sub(1).min(self.rows - 1);
                if new_row != self.row {
                    stream.push('\n');
                }
                self.row = new_row;
                self.pending_wrap = false;
            }
            b'J' => match p1 {
                0 => {
                    for c in self.col..self.cols {
                        self.cells[self.row][c] = ' ';
                    }
                    for r in (self.row + 1)..self.rows {
                        self.cells[r].fill(' ');
                    }
                }
                1 => {
                    for r in 0..self.row {
                        self.cells[r].fill(' ');
                    }
                    for c in 0..=self.col.min(self.cols - 1) {
                        self.cells[self.row][c] = ' ';
                    }
                }
                2 | 3 => {
                    self.clear_all();
                }
                _ => {}
            },
            b'K' => match p1 {
                0 => {
                    for c in self.col..self.cols {
                        self.cells[self.row][c] = ' ';
                    }
                }
                1 => {
                    for c in 0..=self.col.min(self.cols - 1) {
                        self.cells[self.row][c] = ' ';
                    }
                }
                2 => {
                    self.cells[self.row].fill(' ');
                }
                _ => {}
            },
            b'L' => {
                let count = n1.min(self.rows - self.row);
                for _ in 0..count {
                    self.cells.pop();
                    self.cells.insert(self.row, vec![' '; self.cols]);
                }
            }
            b'M' => {
                let count = n1.min(self.rows - self.row);
                for _ in 0..count {
                    self.cells.remove(self.row);
                    self.cells.push(vec![' '; self.cols]);
                }
            }
            b'@' => {
                let count = n1.min(self.cols - self.col);
                let line = &mut self.cells[self.row];
                line.copy_within(self.col..(self.cols - count), self.col + count);
                for c in self.col..(self.col + count) {
                    line[c] = ' ';
                }
            }
            b'P' => {
                let count = n1.min(self.cols - self.col);
                let line = &mut self.cells[self.row];
                line.copy_within((self.col + count)..self.cols, self.col);
                for c in (self.cols - count)..self.cols {
                    line[c] = ' ';
                }
            }
            b'X' => {
                let end = (self.col + n1).min(self.cols);
                for c in self.col..end {
                    self.cells[self.row][c] = ' ';
                }
            }
            b's' => {
                self.saved_row = self.row;
                self.saved_col = self.col;
            }
            b'u' => {
                self.row = self.saved_row.min(self.rows - 1);
                self.col = self.saved_col.min(self.cols - 1);
                self.pending_wrap = false;
            }
            _ => {}
        }
    }

    fn put_char(&mut self, ch: char) {
        if is_zero_width(ch) {
            return;
        }
        if self.pending_wrap {
            self.col = 0;
            self.line_feed();
            self.pending_wrap = false;
        }
        self.cells[self.row][self.col] = ch;
        if self.col + 1 >= self.cols {
            self.pending_wrap = true;
        } else {
            self.col += 1;
        }
    }

    fn line_feed(&mut self) {
        self.pending_wrap = false;
        if self.row + 1 < self.rows {
            self.row += 1;
        } else {
            self.cells.remove(0);
            self.cells.push(vec![' '; self.cols]);
        }
    }

    fn clear_all(&mut self) {
        for r in &mut self.cells {
            r.fill(' ');
        }
    }

    pub(crate) fn text(&self) -> String {
        let mut out = String::with_capacity(self.rows * 64);
        for (idx, row) in self.cells.iter().enumerate() {
            let line: String = row.iter().collect();
            let trimmed = line.trim_end();
            out.push_str(trimmed);
            if idx + 1 < self.rows {
                out.push('\n');
            }
        }
        out
    }
}

fn utf8_seq_len(first: u8) -> usize {
    if first & 0xe0 == 0xc0 {
        2
    } else if first & 0xf0 == 0xe0 {
        3
    } else if first & 0xf8 == 0xf0 {
        4
    } else {
        0
    }
}

fn is_zero_width(ch: char) -> bool {
    matches!(
        ch as u32,
        0x0300..=0x036f
            | 0x1ab0..=0x1aff
            | 0x1dc0..=0x1dff
            | 0x200b..=0x200f
            | 0x202a..=0x202e
            | 0x20d0..=0x20ff
            | 0xfe00..=0xfe0f
            | 0xfe20..=0xfe2f
            | 0xfeff
    )
}

fn parse_csi_nums(bytes: &[u8]) -> Vec<usize> {
    if bytes.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut cur: usize = 0;
    let mut has_digit = false;
    for &b in bytes {
        if b.is_ascii_digit() {
            cur = cur.saturating_mul(10).saturating_add((b - b'0') as usize);
            has_digit = true;
        } else if b == b';' || b == b':' {
            out.push(if has_digit { cur } else { 0 });
            cur = 0;
            has_digit = false;
        }
    }
    if has_digit || !out.is_empty() {
        out.push(if has_digit { cur } else { 0 });
    }
    out
}

// ---------------------------------------------------------------------------
// Screen & prompt parsing
// ---------------------------------------------------------------------------

fn is_horizontal_rule(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.len() < 4 {
        return false;
    }
    let rule_chars = trimmed
        .chars()
        .filter(|&c| matches!(c, '─' | '━' | '═' | '╌' | '╍' | '┄' | '┅' | '┌' | '┐' | '└' | '┘' | '├' | '┤' | '┬' | '┴' | '┼'))
        .count();
    rule_chars >= 4 && rule_chars * 2 >= trimmed.chars().count()
}

fn strip_prompt_chrome(raw: &str) -> String {
    let mut candidate = raw.replace('\u{00a0}', " ");
    for cut in [
        "◉",
        "⏵",
        "─",
        "│",
        "┌",
        "└",
        "⎿",
        "● Recording",
        "⏺ REC",
        "? for shortcuts",
        "auto ·",
        "Gemini Neon",
        "esc to ",
        "enter or f5",
        "Voice: processing",
        "listening…",
        "listening...",
        "keep holding…",
        "keep holding...",
        "Finishing up...",
        "Connecting...",
        "/voice stop",
        "% context left",
    ] {
        if let Some(idx) = candidate.find(cut) {
            candidate.truncate(idx);
        }
    }
    candidate.trim().to_string()
}

fn is_prompt_noise_line(cleaned: &str) -> bool {
    let lower = cleaned.to_ascii_lowercase();
    let exact_or_prefix = [
        "try \"",
        "ask anything",
        "ask codex to do anything",
        "ask a follow-up question",
        "write a prompt or slash command",
        "type a message",
        "send a message",
        "message antigravity",
        "dictate a prompt",
        "no, exit",
        "no, quit",
        "yes, i trust",
        "yes, continue",
        "trust this folder",
        "trust this directory",
        "turned on voice",
        "turned off voice",
        "voice mode enabled",
        "voice mode disabled",
        "voice conversation started",
        "use /voice mute",
        "voice: processing",
        "listening…",
        "listening...",
        "keep holding",
        "finishing up",
        "connecting...",
        "transcribing",
        "input disabled...",
        "● recording",
        "⏺ rec",
        "tap space",
        "hold space",
        "← for agents",
        "shift+tab",
        "? for shortcuts",
        "for shortcuts",
        "enter or f5",
        "esc to discard",
        "esc to cancel",
        "esc to interrupt",
    ];
    if exact_or_prefix.iter().any(|p| lower.starts_with(p)) {
        return true;
    }
    let anywhere_ui = [
        "for shortcuts",
        "enter or f5",
        "esc to discard",
        "esc to cancel",
        "esc to interrupt",
        "● recording",
        "⏺ rec",
        "trust this folder",
        "trust this directory",
        "no, exit",
        "no, quit",
        "yes, i trust",
        "yes, continue",
        "turned on voice",
        "turned off voice",
        "voice mode enabled",
        "voice mode disabled",
        "voice conversation started",
        "use /voice mute",
        "/voice stop",
        "% context left",
        "ask codex to do anything",
        "ask a follow-up question",
        "write a prompt or slash command",
        "tap to send",
        "tap space",
        "hold space",
        "← for agents",
        "shift+tab",
        "dictate a prompt",
    ];
    anywhere_ui.iter().any(|m| lower.contains(m))
}

/// Extract clean dictated text from a terminal screen produced by Antigravity (`> ...`),
/// Claude (`❯ ...`), or Codex (`› ...`).
/// Supports both single-line prompts and multi-line wrapped text inside a bordered prompt box.
pub(crate) fn extract_prompt_text(provider: NativeDictateProvider, screen: &str) -> Option<String> {
    let marker = match provider {
        NativeDictateProvider::Antigravity => '>',
        NativeDictateProvider::Claude => '❯',
        NativeDictateProvider::Codex => '›',
    };
    let lines: Vec<&str> = screen.lines().collect();
    let mut best: Option<String> = None;

    for (idx, raw_line) in lines.iter().enumerate() {
        // Handle legacy carriage-return overwrites if called on un-emulated text.
        for seg in raw_line.split('\r') {
            let trimmed = seg.trim_start();
            let Some(rest) = trimmed.strip_prefix(marker) else {
                continue;
            };
            let cleaned = strip_prompt_chrome(rest);
            if cleaned.is_empty() || cleaned.starts_with('/') || is_prompt_noise_line(&cleaned) {
                continue;
            }
            if !cleaned.chars().any(|c| c.is_alphanumeric()) {
                continue;
            }

            let mut full = cleaned;

            // If this prompt sits inside horizontal borders (`───`), also collect wrapped continuation rows
            // directly underneath until the closing horizontal border or blank/chrome row.
            let has_top_border = idx > 0
                && (idx.saturating_sub(2)..idx).any(|r| is_horizontal_rule(lines[r]));
            let has_bottom_border = ((idx + 1)..lines.len().min(idx + 8))
                .any(|r| is_horizontal_rule(lines[r]));
            if has_top_border && has_bottom_border && !raw_line.contains('\r') {
                for cont in lines.iter().skip(idx + 1) {
                    if is_horizontal_rule(cont) {
                        break;
                    }
                    let ct = cont.trim();
                    if ct.is_empty()
                        || ct.starts_with(marker)
                        || ct.starts_with('/')
                        || is_prompt_noise_line(ct)
                    {
                        break;
                    }
                    let cont_clean = strip_prompt_chrome(ct);
                    if cont_clean.is_empty() || is_prompt_noise_line(&cont_clean) {
                        break;
                    }
                    if !full.ends_with(' ') {
                        full.push(' ');
                    }
                    full.push_str(&cont_clean);
                }
            }

            best = Some(full);
        }
    }
    best
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ScreenFlags {
    pub prompt_ready: bool,
    pub trust_dialog: bool,
    pub warming_up: bool,
    pub recording: bool,
    pub processing: bool,
}

/// Claude Code waits for a person: its first start (the look, the security notes, the sign-in) or an account that is
/// signed out. What they have to do. Desk presses nothing there: the choices and the consent are theirs.
pub(crate) fn claude_needs_person(screen: &str) -> Option<String> {
    claude_first_start(screen).or_else(|| claude_signed_out(screen))
}

fn claude_first_start(screen: &str) -> Option<String> {
    let screen = screen.to_ascii_lowercase();
    let has = |words: &str| screen.contains(words);
    // The same words in a conversation stand above a composer with its hints.
    let working = has("for shortcuts") || has("shift+tab");
    let first_start = (has("choose the text style") && has("run /theme"))
        || (has("security notes") && has("press enter to continue"))
        || has("select login method")
        || has("paste code here if prompted");
    (first_start && !working).then(|| {
        tr!(
            "Claude Code czeka na pierwsze uruchomienie. Otwórz w Desku sesję Claude, przejdź przez pierwsze ekrany i zaloguj się. Potem spróbuj ponownie.",
            "Claude Code waits for its first start. Open a Claude session in Desk, go through the first screens and sign in. Then try again."
        )
        .into()
    })
}

fn claude_signed_out(text: &str) -> Option<String> {
    let text = text.to_ascii_lowercase();
    const SIGNED_OUT: [&str; 5] = [
        "voice mode requires a claude.ai account",
        "please run /login",
        "not logged in",
        "needs a claude.ai login",
        "your login has expired",
    ];
    SIGNED_OUT.iter().any(|words| text.contains(words)).then(|| {
        tr!(
            "Claude nie jest zalogowany. Otwórz w Desku sesję Claude, wpisz /login i zaloguj się. Potem spróbuj ponownie.",
            "Claude is not signed in. Open a Claude session in Desk, type /login and sign in. Then try again."
        )
        .into()
    })
}

pub(crate) fn inspect_screen(
    provider: NativeDictateProvider,
    screen: &str,
    event_log: &str,
) -> ScreenFlags {
    let screen_lower = screen.to_ascii_lowercase();
    let combined_lower = format!("{screen_lower}\n{}", event_log.to_ascii_lowercase());
    let mut flags = ScreenFlags::default();

    match provider {
        NativeDictateProvider::Claude => {
            flags.trust_dialog = screen_lower.contains("trust this folder?")
                || (screen_lower.contains("yes, i trust") && screen_lower.contains("no, exit"));
            let has_fatal_boot = screen_lower.contains("didn't start because")
                || screen_lower.contains("unable to connect to anthropic")
                || screen_lower.contains("failed to connect to api.anthropic.com");
            let has_composer_glyph = screen.lines().any(|l| {
                let t = l.trim_start();
                if let Some(rest) = t.strip_prefix('❯') {
                    let rl = rest.trim().to_ascii_lowercase();
                    !rl.starts_with("no, exit") && !rl.starts_with("yes, i trust")
                } else {
                    false
                }
            });
            let has_chrome = screen_lower.contains("for shortcuts")
                || screen_lower.contains("auto mode")
                || screen_lower.contains("for agents")
                || screen_lower.contains("shift+tab")
                || screen_lower.contains("/effort")
                || screen_lower.contains("claude code")
                || screen_lower.contains("try \"");
            // The choice of a look has the same `❯`: what is typed there would choose for the person.
            flags.prompt_ready = !flags.trust_dialog
                && !has_fatal_boot
                && has_composer_glyph
                && has_chrome
                && claude_needs_person(screen).is_none();

            flags.warming_up = screen_lower.contains("keep holding");
            flags.recording = screen_lower.contains("listening…")
                || screen_lower.contains("listening...")
                || screen_lower.contains("⏺ rec")
                || combined_lower.contains("listening…");
            flags.processing = screen_lower.contains("voice: processing")
                || screen_lower.contains("processing…")
                || screen_lower.contains("processing...");
        }
        NativeDictateProvider::Antigravity => {
            let signing_in = screen_lower.contains("signing in")
                || screen_lower.contains("not signed in")
                || screen_lower.contains("auth needed");
            let has_prompt = screen.lines().any(|l| l.trim_start().starts_with('>'));
            let has_chrome = screen_lower.contains("google ai")
                || screen_lower.contains("auto mode")
                || (screen_lower.contains("for shortcuts")
                    && (screen_lower.contains("gemini") || screen_lower.contains("antigravity")));
            flags.prompt_ready = !signing_in && (has_chrome || (has_prompt && screen_lower.contains("for shortcuts")));

            flags.warming_up = screen_lower.contains("connecting...");
            flags.recording = screen_lower.contains("● recording")
                || screen_lower.contains("recording 00:")
                || screen_lower.contains("enter or f5")
                || screen_lower.contains("esc to discard");
            flags.processing = screen_lower.contains("finishing up")
                || screen_lower.contains("transcribing");
        }
        NativeDictateProvider::Codex => {
            flags.trust_dialog = screen_lower.contains("trust this directory")
                || screen_lower.contains("do you trust the contents of this directory")
                || (screen_lower.contains("yes, continue") && screen_lower.contains("no, quit"));
            let has_fatal_boot = screen_lower.contains("sign in with chatgpt")
                || screen_lower.contains("chatgpt authentication required")
                || screen_lower.contains("failed to start voice mode")
                || screen_lower.contains("voice package unavailable");
            let has_composer_glyph = screen.lines().any(|l| {
                let t = l.trim_start();
                if let Some(rest) = t.strip_prefix('›') {
                    let rl = rest.trim().to_ascii_lowercase();
                    !rl.starts_with("no, quit") && !rl.starts_with("yes, continue")
                } else {
                    false
                }
            });
            let has_chrome = screen_lower.contains("for shortcuts")
                || screen_lower.contains("context left")
                || screen_lower.contains("ask codex")
                || screen_lower.contains("openai codex")
                || screen_lower.contains("welcome to codex");
            flags.prompt_ready =
                !flags.trust_dialog && !has_fatal_boot && has_composer_glyph && has_chrome;

            flags.warming_up = screen_lower.contains("connecting")
                && (screen_lower.contains("voice") || screen_lower.contains("/voice"));
            flags.recording = screen_lower.contains("/voice stop")
                || screen_lower.contains("voice conversation started")
                || (screen_lower.contains("listening")
                    && (screen_lower.contains("voice") || screen_lower.contains("mic")));
            flags.processing = screen_lower.contains("transcribing")
                || screen_lower.contains("voice: processing");
        }
    }

    flags
}

/// Diagnose actionable CLI errors from screen / log output or unexpected process exit.
/// Returns `None` for normal operation or harmless `"No speech detected."` silence.
pub(crate) fn diagnose_cli_error(
    provider: NativeDictateProvider,
    screen: &str,
    event_log: &str,
    exit_code: Option<u32>,
) -> Option<String> {
    let combined = format!("{screen}\n{event_log}");
    let lower = combined.to_ascii_lowercase();

    match provider {
        NativeDictateProvider::Claude => {
            // The log keeps what is gone from the screen, so a first start is looked for only on the screen.
            if let Some(what) = claude_first_start(screen).or_else(|| claude_signed_out(&combined)) {
                return Some(what);
            }
            if lower.contains("didn't start because this folder isn't trusted")
                || lower.contains("folder isn't trusted")
            {
                return Some(
                    tr!("Claude Code odrzucił folder roboczy jako niezaufany.", "Claude Code does not trust the working folder.")
                        .into(),
                );
            }
            if lower.contains("microphone access is denied")
                || lower.contains("no audio detected from microphone")
            {
                return Some(
                    tr!("Włącz dostęp Claude Code do mikrofonu w ustawieniach systemowych.", "Allow Claude Code to use the microphone in system settings.")
                        .into(),
                );
            }
            if lower.contains("no audio recording tool found")
                || lower.contains("install sox")
            {
                return Some(
                    tr!("Claude Code wymaga SoX do nagrywania głosu (brew install sox).", "Claude Code needs SoX to record audio (brew install sox).")
                        .into(),
                );
            }
            if lower.contains("voice mode is not available")
                || lower.contains("voice mode is turned off")
            {
                return Some(
                    tr!("Tryb głosowy Claude Code jest niedostępny.", "Claude Code voice mode is unavailable.")
                        .into(),
                );
            }
            if lower.contains("voice connection failed")
                || lower.contains("unable to connect to anthropic")
                || lower.contains("failed to connect to api.anthropic.com")
                || lower.contains("enotfound")
            {
                return Some(
                    tr!("Brak połączenia z usługą głosową Anthropic. Sprawdź internet.", "Cannot reach Anthropic voice. Check your internet connection.")
                        .into(),
                );
            }
            if lower.contains("hit your limit")
                || lower.contains("usage limit")
                || lower.contains("rate limit")
            {
                return Some(tr!("Limit konta Claude został wyczerpany.", "The Claude account has reached its usage limit.").into());
            }
        }
        NativeDictateProvider::Antigravity => {
            if lower.contains("not signed in")
                || lower.contains("run 'agy login'")
                || lower.contains("auth needed")
                || lower.contains("permission your current sign-in does not carry")
            {
                return Some(
                    "Dyktowanie Antigravity wymaga zalogowania (uruchom: agy login).".into(),
                );
            }
            if (lower.contains("microphone") && (lower.contains("denied") || lower.contains("permission")))
                || lower.contains("dictation_no_audio")
            {
                return Some(
                    "Brak dostępu do mikrofonu dla Antigravity — sprawdź ustawienia prywatności macOS."
                        .into(),
                );
            }
            if lower.contains("failed to start voice")
                || lower.contains("dictation_failed")
                || lower.contains("voice dictation isn't available")
            {
                return Some("Dyktowanie Antigravity jest obecnie niedostępne.".into());
            }
            if lower.contains("rate limit")
                || lower.contains("quota exceeded")
                || lower.contains("add ai credits")
            {
                return Some("Limit konta Antigravity został wyczerpany.".into());
            }
        }
        NativeDictateProvider::Codex => {
            if lower.contains("sign in with chatgpt")
                || lower.contains("chatgpt authentication required")
                || lower.contains("authentication is unavailable")
                || lower.contains("your access token could not be refreshed")
                || lower.contains("realtime conversation requires api key auth")
                || lower.contains("not logged in")
                || lower.contains("run `codex login`")
            {
                return Some(
                    "Dyktowanie Codex wymaga zalogowania na konto ChatGPT (uruchom: codex login)."
                        .into(),
                );
            }
            if lower.contains("voice package unavailable")
                || lower.contains("voice startup failed")
                || lower.contains("voice control channel unavailable")
                || lower.contains("failed to start voice mode")
                || lower.contains("failed to connect voice mode")
                || lower.contains("avas realtime calls require conversational realtime")
            {
                return Some(
                    "Natywny tryb głosowy Codex nie jest dostępny w tym środowisku.".into(),
                );
            }
            if lower.contains("microphone")
                && (lower.contains("denied")
                    || lower.contains("permission")
                    || lower.contains("unavailable"))
            {
                return Some(
                    "Brak dostępu do mikrofonu dla Codex — sprawdź ustawienia prywatności macOS."
                        .into(),
                );
            }
            if lower.contains("rate limit")
                || lower.contains("usage limit")
                || lower.contains("quota exceeded")
                || lower.contains("too many requests")
            {
                return Some("Limit konta Codex został wyczerpany.".into());
            }
            if lower.contains("transcription failed")
                || lower.contains("failed to connect")
                || lower.contains("request timeout")
                || lower.contains("enotfound")
            {
                return Some(
                    "Brak połączenia z usługą transkrypcji Codex (ChatGPT) — sprawdź internet."
                        .into(),
                );
            }
        }
    }

    if let Some(code) = exit_code {
        let detail = combined
            .lines()
            .rev()
            .map(str::trim)
            .find(|l| {
                l.len() >= 8
                    && !is_horizontal_rule(l)
                    && l.chars().any(|c| c.is_alphabetic())
                    && !is_prompt_noise_line(l)
            })
            .unwrap_or("");
        if detail.is_empty() {
            return Some(format!(
                "Proces dyktowania {} zakończył się nieoczekiwanie (kod {code}).",
                provider.as_str()
            ));
        }
        return Some(format!(
            "Proces dyktowania {} zakończył się nieoczekiwanie (kod {code}): {detail}",
            provider.as_str()
        ));
    }

    None
}

// ---------------------------------------------------------------------------
// PTY spawning & dictation execution
// ---------------------------------------------------------------------------

fn spawn_warm_pty(
    provider: NativeDictateProvider,
    bin: &Path,
    claude_env: Vec<(String, String)>,
) -> Result<WarmPty, String> {
    let home = crate::env::home();
    let work_dir = resolve_work_dir(provider, &home, &claude_env);

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: PTY_ROWS as u16,
            cols: PTY_COLS as u16,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Nie udało się utworzyć PTY dyktowania: {e}"))?;

    let mut args: Vec<String> = Vec::new();
    match provider {
        NativeDictateProvider::Antigravity => {
            args.push("--no-server".into());
        }
        NativeDictateProvider::Claude => {
            args.extend(
                [
                    "--strict-mcp-config",
                    "--no-chrome",
                    "--settings",
                    CLAUDE_VOICE_SETTINGS_JSON,
                ]
                .into_iter()
                .map(String::from),
            );
        }
        NativeDictateProvider::Codex => {
            args.push("-c".into());
            args.push("check_for_update_on_startup=false".into());
        }
    }

    let mut cmd = super::live_start::voice_pty_command(bin, &args, &work_dir, &home);
    match provider {
        NativeDictateProvider::Antigravity => {}
        NativeDictateProvider::Claude => {
            cmd.env("DISABLE_AUTOUPDATER", "1");
            for (k, v) in &claude_env {
                cmd.env(k, v);
            }
        }
        NativeDictateProvider::Codex => {
            for (k, v) in &claude_env {
                cmd.env(k, v);
            }
        }
    }

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Nie udało się uruchomić dyktowania {}: {e}", provider.as_str()))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Błąd odczytu PTY dyktowania: {e}"))?;
    let writer = Arc::new(Mutex::new(
        pair.master
            .take_writer()
            .map_err(|e| format!("Błąd zapisu PTY dyktowania: {e}"))?,
    ));

    let log_path = crate::env::support_dir().join("voice-dictate-pty.log");
    let _ = fs::write(
        &log_path,
        format!(
            "=== start {} cwd={} ===\n",
            provider.as_str(),
            work_dir.display()
        ),
    );

    let shared = Arc::new(Mutex::new(SharedPtyState {
        screen: VtScreen::new(PTY_ROWS, PTY_COLS),
        event_log: String::new(),
        rx_bytes_since_poll: 0,
        log_path: log_path.clone(),
    }));
    let rx_stop = Arc::new(AtomicBool::new(false));
    let prompt_ready = Arc::new(AtomicBool::new(false));
    let warming_up = Arc::new(AtomicBool::new(false));
    let recording_active = Arc::new(AtomicBool::new(false));
    let processing_active = Arc::new(AtomicBool::new(false));
    let trust_seen_at = Arc::new(Mutex::new(None));
    let exited = Arc::new(AtomicBool::new(false));

    let r_shared = shared.clone();
    let r_stop = rx_stop.clone();
    let r_ready = prompt_ready.clone();
    let r_warm = warming_up.clone();
    let r_rec = recording_active.clone();
    let r_proc = processing_active.clone();
    let r_trust = trust_seen_at.clone();
    let r_exited = exited.clone();
    let r_writer = writer.clone();

    let _ = thread::Builder::new()
        .name(format!("voice-dictate-rx-{}", provider.as_str()))
        .spawn(move || {
            let mut raw = [0u8; 4096];
            while !r_stop.load(Ordering::Acquire) {
                match reader.read(&mut raw) {
                    Ok(0) => {
                        r_exited.store(true, Ordering::Release);
                        break;
                    }
                    Ok(n) => {
                        let chunk = &raw[..n];
                        let (screen_text, event_snapshot, dsr_pos) = {
                            let mut st = r_shared.lock().unwrap_or_else(|e| e.into_inner());
                            let clean = st.screen.feed(chunk);
                            st.rx_bytes_since_poll = st.rx_bytes_since_poll.saturating_add(n);
                            if !clean.is_empty() {
                                if let Ok(mut f) = fs::OpenOptions::new()
                                    .create(true)
                                    .append(true)
                                    .open(&st.log_path)
                                {
                                    let _ = f.write_all(clean.as_bytes());
                                }
                                st.event_log.push_str(&clean);
                                if st.event_log.len() > 24_576 {
                                    let mut cut = st.event_log.len() - 12_288;
                                    while cut < st.event_log.len() && !st.event_log.is_char_boundary(cut) {
                                        cut += 1;
                                    }
                                    st.event_log.drain(..cut);
                                }
                            }
                            let pos = if chunk.windows(4).any(|w| w == b"\x1b[6n") {
                                Some(st.screen.cursor_pos_1based())
                            } else {
                                None
                            };
                            (st.screen.text(), st.event_log.clone(), pos)
                        };

                        if let Some((row, col)) = dsr_pos
                            && let Ok(mut w) = r_writer.lock()
                        {
                            let _ = write!(w, "\x1b[{row};{col}R");
                            let _ = w.flush();
                        }

                        let flags = inspect_screen(provider, &screen_text, &event_snapshot);
                        if flags.trust_dialog {
                            let mut ts = r_trust.lock().unwrap_or_else(|e| e.into_inner());
                            if ts.is_none() {
                                *ts = Some(Instant::now());
                            }
                        } else if flags.prompt_ready {
                            *r_trust.lock().unwrap_or_else(|e| e.into_inner()) = None;
                        }
                        if flags.prompt_ready {
                            r_ready.store(true, Ordering::Release);
                        }
                        r_warm.store(flags.warming_up, Ordering::Release);
                        if flags.recording {
                            r_rec.store(true, Ordering::Release);
                        }
                        r_proc.store(flags.processing, Ordering::Release);
                    }
                    Err(_) => {
                        r_exited.store(true, Ordering::Release);
                        break;
                    }
                }
            }
        });

    Ok(WarmPty {
        provider,
        env_key: claude_env,
        child,
        master: pair.master,
        writer,
        shared,
        rx_stop,
        prompt_ready,
        warming_up,
        recording_active,
        processing_active,
        trust_seen_at,
        exited,
        last_used: Instant::now(),
    })
}

// ---------------------------------------------------------------------------
// Codex 0.177.1 native subscription dictation (`POST {chatgpt_base_url}/transcribe`)
// ---------------------------------------------------------------------------
//
// Codex 0.177.1 TUI `/voice` only opens a conversational WebRTC/AVAS voice call that plays
// audio and delegates spoken utterances to `background_agent` (and explicitly rejects
// `realtime.type = "transcription"`). Meanwhile, Codex 0.177.1 itself transcribes audio over
// the user's ChatGPT OAuth subscription via `POST {chatgpt_base_url}/transcribe` with
// `multipart/form-data` (`name="file"; filename="audio.wav"`, `Content-Type: audio/wav`) and
// returns `{"text": "..."}` — zero API keys, zero billable Codex LLM turns, verbatim output.

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CodexTranscribeAuth {
    pub access_token: String,
    pub account_id: Option<String>,
    pub exp_secs: Option<u64>,
    pub is_fedramp: bool,
}

fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn decode_jwt_payload(jwt: &str) -> Option<Value> {
    let payload_b64 = jwt.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload_b64)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(payload_b64))
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub(crate) fn parse_codex_auth_json(raw: &str) -> Result<CodexTranscribeAuth, String> {
    let val: Value = serde_json::from_str(raw).map_err(|_| {
        "Nie udało się odczytać danych logowania Codex — uruchom `codex login`.".to_string()
    })?;
    let auth_mode = val
        .get("auth_mode")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let tokens = val.get("tokens").and_then(Value::as_object);
    let access_token = tokens
        .and_then(|t| t.get("access_token"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let Some(access_token) = access_token else {
        if auth_mode == "api_key"
            || val
                .get("OPENAI_API_KEY")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
        {
            return Err(
                "Dyktowanie Codex wymaga zalogowania na konto ChatGPT (nie klucza API) — uruchom `codex login`."
                    .into(),
            );
        }
        return Err(
            "Dyktowanie Codex wymaga zalogowania na konto ChatGPT (uruchom: codex login).".into(),
        );
    };

    let jwt_payload = decode_jwt_payload(access_token);
    let id_payload = tokens
        .and_then(|t| t.get("id_token"))
        .and_then(Value::as_str)
        .and_then(decode_jwt_payload);

    let account_id = tokens
        .and_then(|t| t.get("account_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            jwt_payload
                .as_ref()
                .and_then(|p| p.pointer("/https:~1~1api.openai.com~1auth/chatgpt_account_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .or_else(|| {
            id_payload
                .as_ref()
                .and_then(|p| p.pointer("/https:~1~1api.openai.com~1auth/chatgpt_account_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });

    let exp_secs = jwt_payload
        .as_ref()
        .and_then(|p| p.get("exp"))
        .and_then(Value::as_u64);

    let is_fedramp = [jwt_payload.as_ref(), id_payload.as_ref()]
        .into_iter()
        .flatten()
        .any(|p| {
            p.get("iss")
                .and_then(Value::as_str)
                .is_some_and(|s| s.to_ascii_lowercase().contains("gov."))
                || p.pointer("/https:~1~1api.openai.com~1auth/chatgpt_plan_type")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.to_ascii_lowercase().contains("fedramp"))
        });

    Ok(CodexTranscribeAuth {
        access_token: access_token.to_string(),
        account_id,
        exp_secs,
        is_fedramp,
    })
}

pub(crate) fn resolve_codex_transcribe_url(config_toml: Option<&str>, is_fedramp: bool) -> String {
    let configured = config_toml
        .and_then(|raw| toml::from_str::<toml::Value>(raw).ok())
        .and_then(|doc| {
            doc.get("chatgpt_base_url")
                .and_then(toml::Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    let base = configured.unwrap_or_else(|| {
        if is_fedramp {
            CODEX_FEDRAMP_CHATGPT_BASE_URL.to_string()
        } else {
            CODEX_DEFAULT_CHATGPT_BASE_URL.to_string()
        }
    });
    let trimmed = base.trim_end_matches('/');
    if trimmed.ends_with("/transcribe") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/transcribe")
    }
}

fn load_codex_auth(codex_home: &Path, is_default_home: bool) -> Result<CodexTranscribeAuth, String> {
    let auth_path = codex_home.join("auth.json");
    if let Ok(raw) = fs::read_to_string(&auth_path) {
        return parse_codex_auth_json(&raw);
    }
    #[cfg(all(target_os = "macos", not(test)))]
    if is_default_home {
        if let Ok(out) = crate::background::command("/usr/bin/security")
            .args(["find-generic-password", "-s", "Codex Auth", "-w"])
            .output()
            && out.status.success()
        {
            let raw = String::from_utf8_lossy(&out.stdout);
            if !raw.trim().is_empty() {
                return parse_codex_auth_json(raw.trim());
            }
        }
    }
    #[cfg(not(all(target_os = "macos", not(test))))]
    let _ = is_default_home;
    Err("Dyktowanie Codex wymaga zalogowania na konto ChatGPT (uruchom: codex login).".into())
}

pub(crate) fn encode_wav_pcm16_mono(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let riff_size = 36u32.saturating_add(data_bytes);
    let byte_rate = sample_rate.saturating_mul(2);
    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM audio format
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        let clamped = s.clamp(-1.0, 1.0);
        let q = (clamped * i16::MAX as f32).round() as i16;
        out.extend_from_slice(&q.to_le_bytes());
    }
    out
}

pub(crate) fn build_codex_transcribe_multipart(wav_bytes: &[u8], boundary: &str) -> Vec<u8> {
    let header = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n"
    );
    let footer = format!("\r\n--{boundary}--\r\n");
    let mut body = Vec::with_capacity(header.len() + wav_bytes.len() + footer.len());
    body.extend_from_slice(header.as_bytes());
    body.extend_from_slice(wav_bytes);
    body.extend_from_slice(footer.as_bytes());
    body
}

pub(crate) fn parse_codex_transcribe_response(body: &str) -> Result<String, String> {
    let val: Value = serde_json::from_str(body)
        .map_err(|_| "Nieprawidłowa odpowiedź usługi transkrypcji Codex.".to_string())?;
    let text = val
        .get("text")
        .and_then(Value::as_str)
        .ok_or_else(|| "Usługa transkrypcji Codex nie zwróciła pola `text`.".to_string())?;
    Ok(text.trim().to_string())
}

pub(crate) fn diagnose_codex_http_error(status: u16, body: &str) -> String {
    let lower = body.to_ascii_lowercase();
    match status {
        401 => "Sesja Codex wygasła — zaloguj się ponownie przez `codex login`.".into(),
        403 => {
            if lower.contains("cloudflare") || lower.contains("challenge") {
                "Usługa transkrypcji ChatGPT/Codex zablokowała żądanie — użyj lokalnego Whispera lub spróbuj ponownie."
                    .into()
            } else {
                "Konto Codex nie ma uprawnień do dyktowania (sprawdź plan ChatGPT lub `codex login`)."
                    .into()
            }
        }
        429 => "Limit konta Codex został wyczerpany.".into(),
        500..=599 => format!(
            "Usługa transkrypcji Codex (ChatGPT) jest chwilowo niedostępna (HTTP {status})."
        ),
        _ => {
            let detail = serde_json::from_str::<Value>(body)
                .ok()
                .and_then(|v| {
                    v.pointer("/error/message")
                        .or_else(|| v.get("detail"))
                        .or_else(|| v.get("message"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                })
                .unwrap_or_default();
            if detail.is_empty() {
                format!("Transkrypcja Codex nie powiodła się (HTTP {status}).")
            } else {
                format!("Transkrypcja Codex nie powiodła się (HTTP {status}): {detail}")
            }
        }
    }
}

pub(crate) fn parse_codex_account_read_response(msg: &Value) -> Result<(), String> {
    if let Some(err) = msg.get("error").filter(|v| !v.is_null()) {
        let message = err
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("Błąd odświeżania sesji Codex");
        return Err(
            diagnose_cli_error(NativeDictateProvider::Codex, message, "", None)
                .unwrap_or_else(|| format!("Odświeżenie sesji Codex nie powiodło się: {message}")),
        );
    }
    let account_type = msg
        .pointer("/result/account/type")
        .and_then(Value::as_str)
        .unwrap_or("");
    if account_type == "chatgpt" {
        Ok(())
    } else {
        Err("Dyktowanie Codex wymaga zalogowania na konto ChatGPT (uruchom: codex login).".into())
    }
}

/// Ask Codex itself (`codex app-server` `account/read` with `refreshToken: true`) to refresh
/// its ChatGPT OAuth token on disk so Desk never rotates refresh tokens behind Codex's back.
fn refresh_codex_auth_via_app_server(
    codex_bin: &Path,
    codex_env: &[(String, String)],
    work_dir: &Path,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    refresh_codex_auth_via_app_server_checked(
        codex_bin,
        codex_env,
        work_dir,
        &|| !cancelled.load(Ordering::Acquire),
    )
}

fn refresh_codex_auth_via_app_server_checked(
    codex_bin: &Path,
    codex_env: &[(String, String)],
    work_dir: &Path,
    allow_continue: &(dyn Fn() -> bool + Send + Sync),
) -> Result<(), String> {
    if !allow_continue() {
        return Err("Anulowano odświeżanie sesji Codex.".into());
    }
    let mut cmd = crate::background::command(codex_bin);
    cmd.args([
        "app-server",
        "--listen",
        "stdio://",
        "-c",
        "check_for_update_on_startup=false",
    ])
    .current_dir(work_dir)
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    for (k, v) in codex_env {
        cmd.env(k, v);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Nie udało się uruchomić codex app-server: {e}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Brak stdin dla codex app-server".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Brak stdout dla codex app-server".to_string())?;

    let (msg_tx, msg_rx) = mpsc::sync_channel::<Value>(32);
    let _reader = thread::Builder::new()
        .name("voice-dictate-codex-refresh".into())
        .spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(trimmed)
                    && msg_tx.send(val).is_err()
                {
                    break;
                }
            }
        });

    let write_line = |w: &mut std::process::ChildStdin, payload: &Value| -> Result<(), String> {
        w.write_all(payload.to_string().as_bytes())
            .and_then(|_| w.write_all(b"\n"))
            .and_then(|_| w.flush())
            .map_err(|e| format!("Błąd komunikacji z codex app-server: {e}"))
    };

    let wait_id = |expected: u64, timeout: Duration| -> Result<Value, String> {
        let deadline = Instant::now() + timeout;
        while allow_continue() {
            let rem = deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                return Err("Przekroczono czas odświeżania sesji Codex.".into());
            }
            match msg_rx.recv_timeout(rem.min(Duration::from_millis(40))) {
                Ok(msg) => {
                    if msg.get("id").and_then(Value::as_u64) == Some(expected) {
                        return Ok(msg);
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("Proces codex app-server zakończył pracę podczas odświeżania sesji.".into());
                }
            }
        }
        Err("Anulowano odświeżanie sesji Codex.".into())
    };

    let outcome = (|| -> Result<(), String> {
        write_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": { "name": "desk", "version": env!("CARGO_PKG_VERSION") },
                    "capabilities": {}
                }
            }),
        )?;
        let _ = wait_id(1, Duration::from_secs(5))?;
        write_line(&mut stdin, &json!({ "jsonrpc": "2.0", "method": "initialized" }))?;
        write_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "account/read",
                "params": { "refreshToken": true }
            }),
        )?;
        let resp = wait_id(2, Duration::from_secs(8))?;
        parse_codex_account_read_response(&resp)
    })();

    drop(stdin);
    super::tts::kill_process_tree(child);
    outcome
}

fn post_codex_transcribe(
    url: &str,
    auth: &CodexTranscribeAuth,
    wav_bytes: &[u8],
    cancelled: &AtomicBool,
) -> Result<Result<String, (u16, String)>, String> {
    post_codex_transcribe_checked(
        url,
        auth,
        wav_bytes,
        &|| !cancelled.load(Ordering::Acquire),
        false,
    )
}

fn post_codex_transcribe_checked(
    url: &str,
    auth: &CodexTranscribeAuth,
    wav_bytes: &[u8],
    allow_continue: &(dyn Fn() -> bool + Send + Sync),
    require_openai_host: bool,
) -> Result<Result<String, (u16, String)>, String> {
    use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue, USER_AGENT};

    if !allow_continue() {
        return Err("Anulowano dyktowanie Codex.".to_string());
    }
    let parsed = url::Url::parse(url)
        .map_err(|_| "Nieprawidłowy adres usługi transkrypcji Codex.".to_string())?;
    if require_openai_host {
        if !crate::remote_audio_codex::is_approved_openai_call_url(url) {
            return Err("Konfiguracja Codexa wskazuje adres spoza OpenAI — używam głosu lokalnego.".into());
        }
    } else {
        let is_loopback = matches!(parsed.host_str(), Some("127.0.0.1" | "localhost" | "::1"));
        if parsed.scheme() != "https" && !(parsed.scheme() == "http" && is_loopback) {
            return Err("Adres usługi transkrypcji Codex musi używać HTTPS.".into());
        }
    }
    if auth.access_token.is_empty() || auth.access_token.bytes().any(|b| b.is_ascii_control()) {
        return Err("Nieprawidłowy token sesji Codex — uruchom `codex login`.".into());
    }

    let mut auth_header = HeaderValue::from_str(&format!("Bearer {}", auth.access_token))
        .map_err(|_| "Nieprawidłowy nagłówek autoryzacji Codex.".to_string())?;
    auth_header.set_sensitive(true);

    let boundary = format!(
        "desk-codex-{:016x}{:016x}",
        rand::random::<u64>(),
        rand::random::<u64>()
    );
    let body = build_codex_transcribe_multipart(wav_bytes, &boundary);
    let content_type = format!("multipart/form-data; boundary={boundary}");

    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    #[allow(deprecated)]
    let crypto = rustls::crypto::ring::default_provider();
    let mut tls = rustls::ClientConfig::builder_with_provider(Arc::new(crypto))
        .with_safe_default_protocol_versions()
        .map_err(|_| "Nie można skonfigurować TLS dla transkrypcji Codex.".to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    tls.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "Nie można uruchomić klienta sieciowego Codex.".to_string())?;

    let result = rt.block_on(async {
        if !allow_continue() {
            return Err("Anulowano dyktowanie Codex.".to_string());
        }
        let client = reqwest::Client::builder()
            .https_only(parsed.scheme() == "https")
            .tls_backend_preconfigured(tls)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(CODEX_TRANSCRIBE_TIMEOUT)
            .build()
            .map_err(|_| "Nie można skonfigurować klienta HTTP Codex.".to_string())?;

        let mut req = client
            .post(url)
            .header(AUTHORIZATION, auth_header)
            .header(USER_AGENT, CODEX_USER_AGENT)
            .header("originator", "codex_cli_rs")
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, content_type)
            .body(body);
        if let Some(account_id) = auth
            .account_id
            .as_deref()
            .filter(|id| !id.is_empty() && !id.bytes().any(|b| b.is_ascii_control()))
        {
            req = req.header("chatgpt-account-id", account_id);
        }

        let wait_cancel = async {
            while allow_continue() {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        };
        let send_fut = req.send();
        tokio::pin!(wait_cancel);
        tokio::pin!(send_fut);

        let mut response = tokio::select! {
            biased;
            _ = &mut wait_cancel => return Err("Anulowano dyktowanie Codex.".to_string()),
            res = &mut send_fut => res.map_err(|_| {
                "Brak połączenia z usługą transkrypcji Codex (ChatGPT) — sprawdź internet.".to_string()
            })?,
        };
        let status = response.status().as_u16();
        let mut resp_bytes = Vec::new();
        loop {
            if !allow_continue() {
                return Err("Anulowano dyktowanie Codex.".to_string());
            }
            let next_chunk = tokio::select! {
                biased;
                _ = &mut wait_cancel => return Err("Anulowano dyktowanie Codex.".to_string()),
                chunk = response.chunk() => chunk.map_err(|_| {
                    "Nie można odczytać odpowiedzi usługi transkrypcji Codex.".to_string()
                })?,
            };
            let Some(chunk) = next_chunk else { break };
            let remaining = CODEX_TRANSCRIBE_MAX_RESPONSE_BYTES.saturating_sub(resp_bytes.len());
            if chunk.len() > remaining {
                resp_bytes.extend_from_slice(&chunk[..remaining]);
                break;
            }
            resp_bytes.extend_from_slice(&chunk);
        }
        let resp_text = String::from_utf8_lossy(&resp_bytes).into_owned();
        if (200..300).contains(&status) {
            Ok(Ok(resp_text))
        } else {
            Ok(Err((status, resp_text)))
        }
    });
    rt.shutdown_background();
    result
}

/// What the microphone has heard until somebody, or the silence, ended it.
#[derive(Default)]
struct Recording {
    audio: Vec<f32>,
    peak: f32,
    speech_samples: usize,
    /// Nobody pressed anything: the sentence was over.
    by_silence: bool,
}

/// "Tak", said quickly. Anything shorter is a knock.
const SHORTEST_WORD_MS: usize = 150;

/// Notices that a sentence is over, however long it was.
fn sentence_end(rate: u32) -> Vad {
    Vad::with_limit(rate, SENTENCE_PAUSE_MS, CODEX_MAX_RECORDING_SECS, SHORTEST_WORD_MS)
}

/// Records until it is told to finish or until the limit; with `sentence` only until one sentence is over.
/// None: it was cancelled, or nobody said a sentence.
fn record(
    frames: &mpsc::Receiver<Result<AudioFrame<Block>, String>>,
    stop_rx: &mpsc::Receiver<StopCmd>,
    cancelled: &AtomicBool,
    rate: u32,
    mut sentence: Option<Vad>,
    mut on_level: impl FnMut(f32),
) -> Result<Option<Recording>, String> {
    let max_samples = (rate as usize).saturating_mul(CODEX_MAX_RECORDING_SECS);
    let mut heard = Recording {
        audio: Vec::with_capacity((rate as usize).saturating_mul(6)),
        ..Recording::default()
    };
    while !cancelled.load(Ordering::Acquire) {
        match stop_rx.try_recv() {
            Ok(StopCmd::Finish) | Err(mpsc::TryRecvError::Disconnected) => {
                return Ok(match &mut sentence {
                    Some(vad) => vad.finish().map(|audio| Recording { audio, ..heard }),
                    None => Some(heard),
                });
            }
            Ok(StopCmd::Cancel) => {
                cancelled.store(true, Ordering::Release);
                break;
            }
            Err(mpsc::TryRecvError::Empty) => {}
        }
        match frames.recv_timeout(Duration::from_millis(30)) {
            Ok(Ok(frame)) => {
                let block = frame.data;
                let rms = (block.iter().map(|s| s * s).sum::<f32>() / VAD_BLOCK_N as f32).sqrt();
                heard.peak = block.iter().fold(heard.peak, |peak, s| peak.max(s.abs()));
                if rms > 0.006 {
                    heard.speech_samples = heard.speech_samples.saturating_add(VAD_BLOCK_N);
                }
                on_level(rms);
                if let Some(vad) = &mut sentence {
                    if let Some(audio) = vad.push(block).1 {
                        return Ok(Some(Recording { audio, by_silence: true, ..heard }));
                    }
                    continue;
                }
                let room = max_samples.saturating_sub(heard.audio.len());
                heard.audio.extend_from_slice(&block[..room.min(block.len())]);
                if heard.audio.len() >= max_samples {
                    return Ok(Some(heard));
                }
            }
            Ok(Err(err)) => return Err(err),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("Mikrofon został rozłączony.".into());
            }
        }
    }
    Ok(None)
}

/// Most letters are not Latin, and both languages of Desk are written with those.
pub(crate) fn other_alphabet(text: &str) -> bool {
    let latin = |c: &char| matches!(c, 'a'..='z' | 'A'..='Z' | '\u{c0}'..='\u{24f}' | '\u{1e00}'..='\u{1eff}');
    let letters: Vec<char> = text.chars().filter(|c| c.is_alphabetic()).collect();
    letters.iter().filter(|c| latin(c)).count() * 2 < letters.len()
}
/// The words of 16 kHz mono sound that did not come from the microphone of this computer, by the same service as the
/// dictation of Codex. Empty when it heard none.
///
/// Checks `allow_send()` right before loading auth, refreshing tokens, posting audio, and retrying after 401,
/// and restricts the destination strictly to approved OpenAI HTTPS hosts.
pub(crate) fn transcribe_with_codex(
    app: &AppHandle,
    call_account: &[(String, String)],
    samples: &[f32],
    allow_send: &(dyn Fn() -> bool + Send + Sync),
) -> Result<String, String> {
    if !allow_send() {
        return Err("Anulowano dyktowanie Codex.".into());
    }
    let audio = super::mic::prepare_stt_audio(samples, super::stt::RATE);
    if audio.is_empty() {
        return Ok(String::new());
    }
    let hub = app.state::<NativeDictateHub>();
    let env = hub.transcription_env(Some(call_account));
    let bin = find_provider_bin(NativeDictateProvider::Codex).ok_or("Codex is not installed")?;
    let home = crate::env::home();
    codex_words_checked(
        &bin,
        &home,
        &env,
        &encode_wav_pcm16_mono(&audio, super::stt::RATE),
        allow_send,
        true,
    )
}

pub(crate) fn codex_words_checked(
    bin: &Path,
    home: &Path,
    env: &[(String, String)],
    wav: &[u8],
    allow_send: &(dyn Fn() -> bool + Send + Sync),
    require_openai_host: bool,
) -> Result<String, String> {
    if !allow_send() {
        return Err("Anulowano dyktowanie Codex.".into());
    }
    let codex_home = codex_home_dir(home, env);
    let is_default_home = codex_home == home.join(".codex");
    if require_openai_host && !crate::remote_audio_codex::codex_config_endpoint_allowed(&codex_home, env) {
        return Err("Konfiguracja Codexa wskazuje adres spoza OpenAI — używam głosu lokalnego.".into());
    }
    let work_dir = resolve_work_dir(NativeDictateProvider::Codex, home, env);
    let renewed = || {
        if !allow_send() {
            return Err("Anulowano dyktowanie Codex.".into());
        }
        refresh_codex_auth_via_app_server_checked(bin, env, &work_dir, allow_send)?;
        if !allow_send() {
            return Err("Anulowano dyktowanie Codex.".into());
        }
        load_codex_auth(&codex_home, is_default_home)
    };
    let mut auth = load_codex_auth(&codex_home, is_default_home)?;
    let config = fs::read_to_string(codex_home.join("config.toml")).ok();
    let url = resolve_codex_transcribe_url(config.as_deref(), auth.is_fedramp);
    if require_openai_host && !crate::remote_audio_codex::is_approved_openai_call_url(&url) {
        return Err("Konfiguracja Codexa wskazuje adres spoza OpenAI — używam głosu lokalnego.".into());
    }
    if auth.exp_secs.is_some_and(|exp| exp <= unix_now_secs().saturating_add(60)) {
        auth = renewed()?;
    }
    if !allow_send() {
        return Err("Anulowano dyktowanie Codex.".into());
    }
    let mut answer = post_codex_transcribe_checked(&url, &auth, wav, allow_send, require_openai_host)?;
    if matches!(answer, Err((401, _))) {
        if !allow_send() {
            return Err("Anulowano dyktowanie Codex.".into());
        }
        let fresh = renewed()?;
        if !allow_send() {
            return Err("Anulowano dyktowanie Codex.".into());
        }
        answer = post_codex_transcribe_checked(&url, &fresh, wav, allow_send, require_openai_host)?;
    }
    match answer {
        Ok(body) => parse_codex_transcribe_response(&body),
        Err((status, body)) => Err(diagnose_codex_http_error(status, &body)),
    }
}

#[allow(clippy::too_many_arguments)]
fn run_codex_dictation(
    app: &AppHandle,
    bin: PathBuf,
    capture_id: u64,
    owner: Option<MicOwner>,
    held: bool,
    hold_id: Option<u64>,
    stop_rx: mpsc::Receiver<StopCmd>,
    cancelled: Arc<AtomicBool>,
) -> CaptureOutcome {
    let started_at = Instant::now();
    let hub = app.state::<NativeDictateHub>();
    let codex_env = hub.transcription_env(None);
    let home = crate::env::home();
    let codex_home = codex_home_dir(&home, &codex_env);
    let is_default_home = codex_home == home.join(".codex");
    let work_dir = resolve_work_dir(NativeDictateProvider::Codex, &home, &codex_env);

    // 1. Pre-flight check: verify ChatGPT subscription auth BEFORE holding the mic,
    // so an unauthenticated or API-key-only Codex setup seamlessly falls back to local Whisper.
    let mut auth = match load_codex_auth(&codex_home, is_default_home) {
        Ok(a) => a,
        Err(err) => {
            hub.invalidate_codex_env_cache();
            return CaptureOutcome::FallbackToLocal(err);
        }
    };
    if let Some(exp) = auth.exp_secs
        && exp <= unix_now_secs().saturating_add(60)
    {
        if let Err(err) = refresh_codex_auth_via_app_server(&bin, &codex_env, &work_dir, &cancelled)
        {
            hub.invalidate_codex_env_cache();
            return CaptureOutcome::FallbackToLocal(err);
        }
        match load_codex_auth(&codex_home, is_default_home) {
            Ok(refreshed) => auth = refreshed,
            Err(err) => {
                hub.invalidate_codex_env_cache();
                return CaptureOutcome::FallbackToLocal(err);
            }
        }
    }

    let config_toml = fs::read_to_string(codex_home.join("config.toml")).ok();
    let transcribe_url = resolve_codex_transcribe_url(config_toml.as_deref(), auth.is_fedramp);

    // 2. Open CoreAudio mic immediately and stream real RMS levels to the Desk waveform.
    #[cfg(target_os = "macos")]
    if let Err(err) = super::mic::permission() {
        return CaptureOutcome::Failed(err);
    }
    if cancelled.load(Ordering::Acquire) {
        return CaptureOutcome::Done;
    }

    let (audio_tx, audio_rx) = mpsc::sync_channel(24);
    let (stream, rate) = match super::mic::open_input_stream(audio_tx, Arc::new(CaptureGate::default()))
    {
        Ok(pair) => pair,
        Err(err) => return CaptureOutcome::Failed(err),
    };
    if let Err(err) = stream.play() {
        return CaptureOutcome::Failed(format!("Nie udało się uruchomić mikrofonu: {err}"));
    }

    // Whoever holds the key starts to speak when Desk says that it listens: with the first sound.
    let mut told = owner != Some(MicOwner::Hold);
    if told {
        super::listening(app, true, held, Some(capture_id), owner, hold_id);
    }

    let mut next_level = Instant::now();
    let sentence = owner.is_some_and(MicOwner::ends_by_silence).then(|| sentence_end(rate));
    let heard = record(&audio_rx, &stop_rx, &cancelled, rate, sentence, |rms| {
        if !told {
            told = true;
            super::listening(app, true, held, Some(capture_id), owner, hold_id);
        }
        let now = Instant::now();
        if now >= next_level {
            let level = (rms / 0.08).clamp(0.0, 1.0);
            crate::freefall::emit_ui(
                app,
                "voice://level",
                json!({ "level": level, "rms": rms, "muted": false }),
            );
            next_level = now + Duration::from_nanos(1_000_000_000 / 15);
        }
    });

    // Release CoreAudio immediately before network transcription.
    drop(stream);

    let heard = match heard {
        Ok(Some(heard)) => heard,
        Ok(None) => return CaptureOutcome::NoWords,
        Err(err) => return CaptureOutcome::Failed(err),
    };
    if heard.by_silence
        && hub.take(Which { capture_id: Some(capture_id), ..Which::default() }).is_some()
    {
        super::sentence_over(app, capture_id, owner);
    }

    // Ignore ultra-short accidental taps or pure silence (same benign no-speech behavior as Claude).
    let min_samples = (rate as usize) / 6; // ~165ms
    if heard.audio.len() < min_samples
        || (heard.peak < 0.012 && heard.speech_samples < (rate as usize) / 10)
    {
        return CaptureOutcome::NoWords;
    }

    // 3. Resample to 16kHz mono PCM16 WAV (with high-pass + gentle AGC) and POST to Codex `/transcribe`.
    let pcm_16k = super::mic::prepare_stt_audio(&heard.audio, rate);
    if pcm_16k.is_empty() {
        return CaptureOutcome::NoWords;
    }
    let wav = encode_wav_pcm16_mono(&pcm_16k, super::stt::RATE);

    let mut attempt = post_codex_transcribe(&transcribe_url, &auth, &wav, &cancelled);
    if let Ok(Err((401, _))) = &attempt
        && !cancelled.load(Ordering::Acquire)
        && refresh_codex_auth_via_app_server(&bin, &codex_env, &work_dir, &cancelled).is_ok()
        && let Ok(refreshed) = load_codex_auth(&codex_home, is_default_home)
    {
        auth = refreshed;
        attempt = post_codex_transcribe(&transcribe_url, &auth, &wav, &cancelled);
    }

    if cancelled.load(Ordering::Acquire) {
        return CaptureOutcome::Done;
    }

    match attempt {
        Ok(Ok(body)) => match parse_codex_transcribe_response(&body) {
            Ok(text) if !text.is_empty() => {
                let duration_ms = started_at.elapsed().as_millis() as u64;
                crate::freefall::emit_ui(
                    app,
                    "voice://final",
                    json!({
                        "text": text,
                        "language": "pl",
                        "durationMs": duration_ms,
                        "captureId": capture_id,
                        "owner": owner,
                        "holdId": hold_id,
                    }),
                );
                CaptureOutcome::Done
            }
            Ok(_) => CaptureOutcome::NoWords,
            Err(err) => CaptureOutcome::Failed(err),
        },
        Ok(Err((status, body))) => {
            if matches!(status, 401 | 403 | 429) {
                hub.invalidate_codex_env_cache();
            }
            CaptureOutcome::Failed(diagnose_codex_http_error(status, &body))
        }
        Err(err) => CaptureOutcome::Failed(err),
    }
}

#[allow(clippy::too_many_arguments)]
fn run_native_dictation(
    app: &AppHandle,
    provider: NativeDictateProvider,
    bin: PathBuf,
    capture_id: u64,
    owner: Option<MicOwner>,
    held: bool,
    hold_id: Option<u64>,
    stop_rx: mpsc::Receiver<StopCmd>,
    cancelled: Arc<AtomicBool>,
) -> CaptureOutcome {
    if provider == NativeDictateProvider::Codex {
        return run_codex_dictation(
            app, bin, capture_id, owner, held, hold_id, stop_rx, cancelled,
        );
    }

    let started_at = Instant::now();

    // Notify frontend immediately so the composer waveform appears right away. Whoever holds the key starts to speak
    // when Desk says that it listens, so there it waits until the program really records.
    let mut told = owner != Some(MicOwner::Hold);
    if told {
        super::listening(app, true, held, Some(capture_id), owner, hold_id);
    }

    let hub = app.state::<NativeDictateHub>();
    let claude_env = match provider {
        NativeDictateProvider::Claude => hub.cached_claude_env(),
        NativeDictateProvider::Antigravity | NativeDictateProvider::Codex => Vec::new(),
    };

    let (mut pty, was_warm) = match hub.take_warm(provider, &claude_env) {
        Some(warm) => (warm, true),
        None => match spawn_warm_pty(provider, &bin, claude_env) {
            Ok(fresh) => (fresh, false),
            Err(err) => return CaptureOutcome::FallbackToLocal(err),
        },
    };

    let mut finish_requested = false;

    // 1. Wait for TUI prompt to finish booting (skipped immediately on warm reuse!).
    if !was_warm {
        let boot_deadline = Instant::now() + Duration::from_secs(8);
        let mut trust_attempts: u8 = 0;
        let mut last_trust_action: Option<Instant> = None;
        let mut boot_tick: u32 = 0;

        while !cancelled.load(Ordering::Acquire)
            && !pty.prompt_ready.load(Ordering::Acquire)
            && Instant::now() < boot_deadline
        {
            match stop_rx.recv_timeout(Duration::from_millis(35)) {
                Ok(StopCmd::Cancel) => {
                    cancelled.store(true, Ordering::Release);
                    break;
                }
                Ok(StopCmd::Finish) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                    finish_requested = true;
                    break;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }

            // Gentle connecting pulse so the UI feels alive during first cold boot.
            boot_tick = boot_tick.wrapping_add(1);
            if boot_tick.is_multiple_of(3) {
                let lv = 0.06 + (((boot_tick as f32) * 0.4).sin().abs() * 0.06);
                crate::freefall::emit_ui(
                    app,
                    "voice://level",
                    json!({ "level": lv, "rms": lv * 0.05, "muted": false }),
                );
            }

            // Handle Claude `Trust this folder?` fallback cleanly (waiting past input-refusal debounce).
            if provider == NativeDictateProvider::Claude {
                let seen_at = *pty.trust_seen_at.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(t) = seen_at
                    && trust_attempts < 2
                    && t.elapsed() >= CLAUDE_TRUST_ACCEPT_DELAY
                    && last_trust_action.is_none_or(|la| la.elapsed() >= Duration::from_millis(900))
                {
                    trust_attempts += 1;
                    last_trust_action = Some(Instant::now());
                    let _ = pty.write_bytes(b"\x1b[B");
                    thread::sleep(Duration::from_millis(160));
                    let _ = pty.write_bytes(b"\r");
                }
            }

            let exit_code = pty.exit_code();
            let (screen_text, event_log, _) = pty.snapshot();
            if let Some(err) = diagnose_cli_error(provider, &screen_text, &event_log, exit_code) {
                if provider == NativeDictateProvider::Claude {
                    hub.invalidate_claude_env_cache();
                }
                pty.shutdown();
                return CaptureOutcome::FallbackToLocal(err);
            }
            if exit_code.is_some() || pty.exited.load(Ordering::Acquire) {
                pty.shutdown();
                return CaptureOutcome::FallbackToLocal(format!(
                    "Proces dyktowania {} zakończył się podczas uruchamiania.",
                    provider.as_str()
                ));
            }
        }

        if cancelled.load(Ordering::Acquire) || finish_requested {
            pty.shutdown();
            return CaptureOutcome::Done;
        }

        if !pty.prompt_ready.load(Ordering::Acquire) {
            let (screen_text, event_log, _) = pty.snapshot();
            let err = diagnose_cli_error(provider, &screen_text, &event_log, None).unwrap_or_else(
                || {
                    format!(
                        "Przekroczono czas uruchamiania dyktowania {} — sprawdź logowanie lub spróbuj ponownie.",
                        provider.as_str()
                    )
                },
            );
            pty.shutdown();
            return CaptureOutcome::FallbackToLocal(err);
        }

        // Brief settle after first prompt render so keybinding handlers mount.
        thread::sleep(Duration::from_millis(match provider {
            NativeDictateProvider::Claude => 180,
            NativeDictateProvider::Antigravity | NativeDictateProvider::Codex => 220,
        }));
    }

    // 2. Arm dictation in the ready PTY.
    pty.recording_active.store(false, Ordering::Release);
    pty.processing_active.store(false, Ordering::Release);
    pty.warming_up.store(false, Ordering::Release);
    pty.clear_event_log();

    // Clear any residual input text (and clear Claude's awaitingVoiceSubmitDoubleTap state),
    // waiting briefly for the TUI to repaint an empty prompt so prior text never leaks into partials.
    let _ = pty.write_bytes(b"\x15");
    let clear_deadline = Instant::now() + Duration::from_millis(180);
    while Instant::now() < clear_deadline {
        let (screen_text, _, _) = pty.snapshot();
        if extract_prompt_text(provider, &screen_text).is_none() {
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    let stale_before_arm = {
        let (screen_text, _, _) = pty.snapshot();
        extract_prompt_text(provider, &screen_text)
    };

    let mut agy_retried = false;
    let mut claude_slash_fallback_sent = false;
    let dictate_started_at = Instant::now();

    if provider == NativeDictateProvider::Antigravity {
        let _ = pty.write_bytes(b"/voice dictate");
        thread::sleep(Duration::from_millis(220));
        let _ = pty.write_bytes(b"\r");
    } else {
        // Kick off Claude hold-to-talk immediately with first Space pulse.
        let _ = pty.write_bytes(b" ");
    }

    // 3. Active recording loop.
    let mut last_partial = String::new();
    let mut tick: u32 = 0;
    let mut next_pulse = Instant::now() + CLAUDE_HOLD_PULSE;
    let mut next_level_at = Instant::now();
    let mut level_boost: f32 = 0.0;

    while !cancelled.load(Ordering::Acquire) {
        let timeout = match provider {
            NativeDictateProvider::Claude => next_pulse.saturating_duration_since(Instant::now()),
            NativeDictateProvider::Antigravity | NativeDictateProvider::Codex => {
                Duration::from_millis(75)
            }
        };
        match stop_rx.recv_timeout(timeout) {
            Ok(StopCmd::Finish) => {
                finish_requested = true;
                break;
            }
            Ok(StopCmd::Cancel) => {
                cancelled.store(true, Ordering::Release);
                break;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                finish_requested = true;
                break;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }

        if provider == NativeDictateProvider::Claude && Instant::now() >= next_pulse {
            next_pulse = Instant::now() + CLAUDE_HOLD_PULSE;
            // Safety belt: if `--settings` somehow did not enable voice mode after 950ms,
            // run `/voice hold` once and continue pulsing Space.
            if !claude_slash_fallback_sent
                && !pty.recording_active.load(Ordering::Acquire)
                && !pty.warming_up.load(Ordering::Acquire)
                && dictate_started_at.elapsed() >= Duration::from_millis(950)
            {
                claude_slash_fallback_sent = true;
                let _ = pty.write_bytes(b"\x15/voice hold");
                thread::sleep(Duration::from_millis(240));
                let _ = pty.write_bytes(b"\r");
                thread::sleep(Duration::from_millis(320));
                let _ = pty.write_bytes(b"\x15");
                next_pulse = Instant::now() + CLAUDE_HOLD_PULSE;
            } else {
                let _ = pty.write_bytes(b" ");
            }
        }

        if provider == NativeDictateProvider::Antigravity
            && !agy_retried
            && !pty.recording_active.load(Ordering::Acquire)
            && !pty.warming_up.load(Ordering::Acquire)
            && dictate_started_at.elapsed() >= Duration::from_millis(2200)
        {
            agy_retried = true;
            let _ = pty.write_bytes(b"\x15/voice dictate");
            thread::sleep(Duration::from_millis(220));
            let _ = pty.write_bytes(b"\r");
        }

        let exit_code = pty.exit_code();
        let (screen_text, event_log, rx_bytes) = pty.snapshot();
        if let Some(err) = diagnose_cli_error(provider, &screen_text, &event_log, exit_code) {
            if provider == NativeDictateProvider::Claude {
                hub.invalidate_claude_env_cache();
            }
            pty.shutdown();
            return if last_partial.is_empty() {
                CaptureOutcome::FallbackToLocal(err)
            } else {
                CaptureOutcome::Failed(err)
            };
        }
        if exit_code.is_some() || pty.exited.load(Ordering::Acquire) {
            if provider == NativeDictateProvider::Claude {
                hub.invalidate_claude_env_cache();
            }
            pty.shutdown();
            let err = format!(
                "Proces dyktowania {} zakończył się nieoczekiwanie.",
                provider.as_str()
            );
            return if last_partial.is_empty() {
                CaptureOutcome::FallbackToLocal(err)
            } else {
                CaptureOutcome::Failed(err)
            };
        }

        // A version of the program that shows its recording in another way must not leave the person waiting.
        if !told
            && (pty.recording_active.load(Ordering::Acquire) || dictate_started_at.elapsed() > Duration::from_millis(2500))
        {
            told = true;
            super::listening(app, true, held, Some(capture_id), owner, hold_id);
        }

        if let Some(partial) = extract_prompt_text(provider, &screen_text)
            && stale_before_arm.as_deref() != Some(partial.as_str())
            && partial != last_partial
        {
            last_partial = partial.clone();
            level_boost = 0.42;
            crate::freefall::emit_ui(
                app,
                "voice://partial",
                json!({
                    "text": partial,
                    "captureId": capture_id,
                    "owner": owner,
                    "holdId": hold_id,
                }),
            );
        }

        if Instant::now() >= next_level_at {
            next_level_at = Instant::now() + Duration::from_millis(80);
            tick = tick.wrapping_add(1);
            let active_rec = pty.recording_active.load(Ordering::Acquire);
            let rx_activity = ((rx_bytes as f32) / 900.0).min(0.24);
            let lv = if active_rec {
                (0.18 + (((tick as f32) * 0.65).sin().abs() * 0.16) + rx_activity + level_boost)
                    .clamp(0.14, 0.88)
            } else {
                0.08 + (((tick as f32) * 0.5).sin().abs() * 0.06)
            };
            level_boost *= 0.65;
            crate::freefall::emit_ui(
                app,
                "voice://level",
                json!({ "level": lv, "rms": lv * 0.08, "muted": false }),
            );
        }
    }

    // 4. Finalize: stop recording in the CLI and collect the verbatim transcript WITHOUT submitting.
    let mut final_error: Option<String> = None;
    if finish_requested && !cancelled.load(Ordering::Acquire) {
        if provider == NativeDictateProvider::Antigravity {
            // `enter or f5 to insert` — inserts transcription into `>` without sending!
            let _ = pty.write_bytes(b"\r");
        }
        // For Claude (`mode: "hold"`, `autoSubmit: false`), ceasing Space pulses automatically
        // fires Claude's 200ms release timer and inserts the final transcript into `❯` without sending.

        let finalize_start = Instant::now();
        let min_wait = match provider {
            NativeDictateProvider::Claude => Duration::from_millis(320),
            NativeDictateProvider::Antigravity | NativeDictateProvider::Codex => {
                Duration::from_millis(200)
            }
        };
        let wait_limit = finalize_start + Duration::from_millis(4500);
        let mut final_text = last_partial.clone();
        let mut stable_since: Option<Instant> = None;

        while !cancelled.load(Ordering::Acquire) && Instant::now() < wait_limit {
            thread::sleep(Duration::from_millis(60));
            let exit_code = pty.exit_code();
            let (screen_text, event_log, _) = pty.snapshot();
            let flags = inspect_screen(provider, &screen_text, &event_log);
            let screen_lower = screen_text.to_ascii_lowercase();
            let still_busy = flags.processing
                || (provider == NativeDictateProvider::Antigravity && flags.recording)
                || (provider == NativeDictateProvider::Claude
                    && (screen_lower.contains("listening…")
                        || screen_lower.contains("listening...")));

            if let Some(found) = extract_prompt_text(provider, &screen_text)
                && stale_before_arm.as_deref() != Some(found.as_str())
                && found != final_text
            {
                final_text = found;
                stable_since = Some(Instant::now());
            } else if !final_text.is_empty() && stable_since.is_none() && !still_busy {
                stable_since = Some(Instant::now());
            }

            if let Some(err) = diagnose_cli_error(provider, &screen_text, &event_log, exit_code) {
                final_error = Some(err);
                break;
            }
            if exit_code.is_some() || pty.exited.load(Ordering::Acquire) {
                break;
            }

            if finalize_start.elapsed() >= min_wait && !still_busy {
                if !final_text.is_empty()
                    && stable_since.is_some_and(|t| t.elapsed() >= Duration::from_millis(280))
                {
                    break;
                }
                if final_text.is_empty()
                    && event_log.to_ascii_lowercase().contains("no speech detected")
                {
                    break;
                }
            }
        }

        if final_text.trim().is_empty() && !last_partial.trim().is_empty() {
            final_text = last_partial;
        }
        if !final_text.trim().is_empty() && !cancelled.load(Ordering::Acquire) {
            let duration_ms = started_at.elapsed().as_millis() as u64;
            crate::freefall::emit_ui(
                app,
                "voice://final",
                json!({
                    "text": final_text.trim(),
                    "language": "pl",
                    "durationMs": duration_ms,
                    "captureId": capture_id,
                    "owner": owner,
                    "holdId": hold_id,
                }),
            );
            final_error = None;
        }
    }

    // 5. Reset prompt input cleanly (never send a message!) and guarantee mic is released before parking.
    if cancelled.load(Ordering::Acquire) {
        let _ = pty.write_bytes(b"\x1b");
        thread::sleep(Duration::from_millis(80));
        let _ = pty.write_bytes(b"\x15");
    } else {
        // If the provider is still recording/connecting (e.g. timed out), Esc discards it so CoreAudio is free.
        let (s, e, _) = pty.snapshot();
        let f = inspect_screen(provider, &s, &e);
        if f.recording || f.warming_up || f.processing {
            let _ = pty.write_bytes(b"\x1b");
            thread::sleep(Duration::from_millis(100));
        }
        // Ctrl+U clears the dictated prompt text AND clears Claude's awaitingVoiceSubmitDoubleTap flag.
        let _ = pty.write_bytes(b"\x15");
    }
    let reset_deadline = Instant::now() + Duration::from_millis(240);
    while Instant::now() < reset_deadline {
        let (screen_text, _, _) = pty.snapshot();
        if extract_prompt_text(provider, &screen_text).is_none() {
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }

    let safe_to_park = if final_error.is_none()
        && pty.is_alive()
        && pty.prompt_ready.load(Ordering::Acquire)
    {
        let (s, e, _) = pty.snapshot();
        let f = inspect_screen(provider, &s, &e);
        !f.recording && !f.warming_up
    } else {
        false
    };

    if safe_to_park {
        hub.park_warm(pty);
    } else {
        if final_error.is_some() && provider == NativeDictateProvider::Claude {
            hub.invalidate_claude_env_cache();
        }
        pty.shutdown();
    }

    match final_error {
        Some(err) => CaptureOutcome::Failed(err),
        None => CaptureOutcome::Done,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phone_stt_uses_the_verified_account_even_with_warm_dictation() {
        let hub = NativeDictateHub::default();
        let dictation = vec![("CODEX_HOME".into(), "/dictation".into())];
        let verified = vec![("CODEX_HOME".into(), "/verified".into())];
        *hub.codex_env_cache.lock().unwrap() = Some((Instant::now(), dictation.clone()));
        assert_eq!(hub.transcription_env(Some(&verified)), verified);
        assert!(hub.transcription_env(Some(&[])).is_empty());
        assert_eq!(hub.transcription_env(None), dictation);
    }

    #[test]
    fn a_polish_word_written_in_another_alphabet_is_noticed() {
        for text in ["\u{410}\u{433}\u{430}.", "\u{306f}\u{3044}", "\u{41e}\u{43a}, stop"] {
            assert_eq!(other_alphabet(text), text != "\u{41e}\u{43a}, stop", "{text}");
        }
        for text in ["Aha.", "Żółć, źdźbło!", "", "12:30", "Zmień α na 2."] {
            assert!(!other_alphabet(text), "{text}");
        }
    }

    #[test]
    fn dictation_starts_with_claude_and_keeps_what_was_chosen() {
        let claude = Some(NativeDictateProvider::Claude);
        assert_eq!(chosen_provider(""), None, "never chosen: local TinyASR");
        assert_eq!(chosen_provider("local"), None);
        assert_eq!(chosen_provider("codex"), Some(NativeDictateProvider::Codex));
        assert_eq!(chosen_provider("claude"), claude, "manual cloud choice is preserved");
    }

    #[test]
    fn stopping_one_recording_leaves_anybody_elses_alone() {
        let hub = NativeDictateHub::default();
        let start = |id, owner, held| {
            *hub.active.lock().unwrap() = Some(ActiveCapture {
                id,
                owner: Some(owner),
                held,
                hold_id: None,
                stop_tx: mpsc::channel().0,
                cancelled: Arc::default(),
                done: Arc::default(),
            });
        };
        let which = |owner, capture_id| Which { held_only: false, owner, capture_id };
        // Fn is held down while the bar listens, and only then the bar lets go of its own recording.
        start(7, MicOwner::Hold, true);
        assert!(hub.take(which(Some(MicOwner::Live), Some(6))).is_none());
        assert!(hub.take(which(Some(MicOwner::Live), None)).is_none());
        assert!(hub.take(which(None, Some(6))).is_none());
        assert!(hub.is_active());
        assert!(hub.take(which(Some(MicOwner::Hold), Some(7))).is_some());
        assert!(!hub.is_active());
        // Letting the key go ends only what the key has started; without a word about whose, it is anybody's.
        start(8, MicOwner::Chat, false);
        assert!(hub.take(Which { held_only: true, ..Which::default() }).is_none());
        assert!(hub.take(Which::default()).is_some());
    }

    const RATE: u32 = 48_000;

    fn blocks(secs: f32) -> usize {
        (secs * RATE as f32 / VAD_BLOCK_N as f32) as usize
    }

    /// Records `(seconds, volume)` one after another, then somebody ends it, or the microphone breaks.
    fn recorded(
        parts: &[(f32, f32)],
        ended: bool,
        sentence: Option<Vad>,
    ) -> Result<Option<Recording>, String> {
        let (frames, rx) = mpsc::channel();
        let (stop, stop_rx) = mpsc::channel();
        let mut left = 0;
        for &(secs, volume) in parts {
            left += blocks(secs);
            for _ in 0..blocks(secs) {
                frames.send(Ok(AudioFrame { epoch: 0, data: [volume; VAD_BLOCK_N] })).unwrap();
            }
        }
        drop(frames);
        record(&rx, &stop_rx, &AtomicBool::new(false), RATE, sentence, |_| {
            left -= 1;
            if left == 0 && ended {
                stop.send(StopCmd::Finish).unwrap();
            }
        })
    }

    #[test]
    fn a_task_for_the_screen_ends_with_the_silence_after_it() {
        // A sentence longer than what a local model takes at once, with a pause for breath in it.
        let parts = [(5.0, 0.0), (12.0, 0.1), (1.0, 0.0), (8.0, 0.1), (3.0, 0.0)];
        let heard = recorded(&parts, false, Some(sentence_end(RATE))).unwrap().unwrap();
        assert!(heard.by_silence);
        // All of it, without the silence that the microphone has waited through.
        let secs = heard.audio.len() as f32 / RATE as f32;
        assert!((22.0..24.0).contains(&secs), "{secs} s");
    }

    #[test]
    fn a_task_for_the_screen_can_also_be_ended_by_hand() {
        let said = [(1.0, 0.0), (2.0, 0.1), (0.5, 0.0)];
        let heard = recorded(&said, true, Some(sentence_end(RATE))).unwrap().unwrap();
        assert!(!heard.by_silence && heard.audio.len() > 2 * RATE as usize);
        // A fan or a street is no task, although it is no silence either.
        assert!(recorded(&[(3.0, 0.008)], true, Some(sentence_end(RATE))).unwrap().is_none());
    }

    /// "Tak" and "nie" answer the question before a click.
    #[test]
    fn a_short_word_is_a_sentence_and_a_knock_is_none() {
        for ended in [false, true] {
            let said = |secs| recorded(&[(1.0, 0.0), (secs, 0.1), (2.0, 0.0)], ended, Some(sentence_end(RATE)));
            assert!(said(0.2).unwrap().is_some());
        }
        assert!(recorded(&[(1.0, 0.0), (0.1, 0.1), (2.0, 0.0)], true, Some(sentence_end(RATE))).unwrap().is_none());
    }

    #[test]
    fn a_lock_or_a_new_page_ends_also_what_is_only_being_written_down() {
        let hub = NativeDictateHub::default();
        let (first, second) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
        hub.remember(&first);
        hub.remember(&second);
        hub.cancel_all();
        assert!(first.load(Ordering::Acquire) && second.load(Ordering::Acquire));
        let next = Arc::new(AtomicBool::new(false));
        hub.remember(&next);
        assert!(!next.load(Ordering::Acquire));
    }

    #[test]
    fn any_other_dictation_waits_for_whoever_ends_it() {
        let parts = [(2.0, 0.1), (3.0, 0.0), (1.0, 0.1)];
        let heard = recorded(&parts, true, None).unwrap().unwrap();
        assert!(!heard.by_silence);
        assert_eq!(heard.audio.len(), (blocks(2.0) + blocks(3.0) + blocks(1.0)) * VAD_BLOCK_N);
        assert!(recorded(&parts, false, None).is_err(), "the microphone broke");
    }

    #[test]
    fn extracts_clean_dictated_text_from_agy_and_claude_prompts() {
        let agy_screen = "\
────────────────────────────────────────\n\
● Recording 00:02  enter or f5 to insert · esc to discard\n\
> /voice dictate\n\
> Siemano, co tam u Ciebie?  ? for shortcuts\n";
        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Antigravity, agy_screen).as_deref(),
            Some("Siemano, co tam u Ciebie?")
        );

        let claude_screen = "\
❯\u{00a0}Try \"edit <filepath> to…\"\n\
❯ /voice hold\n\
❯ Zrób refactor modułu płatności w desk_2.0◉ xhigh · /effort\n";
        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Claude, claude_screen).as_deref(),
            Some("Zrób refactor modułu płatności w desk_2.0")
        );

        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Antigravity, "> /voice dictate\n> "),
            None
        );
    }

    #[test]
    fn preserves_polish_tech_terms_and_multiline_wrapped_prompts() {
        let claude_multiline = concat!(
            "────────────────────────────────────────\n",
            "❯ Zrób refactor w Claude Code z Opus oraz Google AI i dodaj testy dla\n",
            "  obsługi polskich znaków ąćęłńóśźż\n",
            "────────────────────────────────────────\n",
            "  listening…\n",
        );
        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Claude, claude_multiline).as_deref(),
            Some("Zrób refactor w Claude Code z Opus oraz Google AI i dodaj testy dla obsługi polskich znaków ąćęłńóśźż")
        );

        let agy_multiline = concat!(
            "────────────────────────────────────────\n",
            "> Pierwsza linia długiej wypowiedzi po polsku\n",
            "druga linia bez wcięcia w ramce\n",
            "────────────────────────────────────────\n",
            "? for shortcuts\n",
        );
        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Antigravity, agy_multiline).as_deref(),
            Some("Pierwsza linia długiej wypowiedzi po polsku druga linia bez wcięcia w ramce")
        );

        let trust_dialog = concat!(
            "────────────────────────────────────────\n",
            " Trust this folder?\n",
            " ❯ No, exit\n",
            "   Yes, I trust this folder\n",
        );
        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Claude, trust_dialog),
            None
        );
    }

    #[test]
    fn resolves_claude_state_json_path_for_default_and_secondary_accounts() {
        let home = PathBuf::from("/Users/test");
        assert_eq!(
            claude_state_json_path(&home, &[]),
            PathBuf::from("/Users/test/.claude.json")
        );
        assert_eq!(
            claude_state_json_path(
                &home,
                &[("CLAUDE_CONFIG_DIR".into(), "/Users/test/.claude-firma2".into())]
            ),
            PathBuf::from("/Users/test/.claude-firma2/.claude.json")
        );
    }

    #[test]
    fn vt_screen_preserves_csi_cuf_spaces_utf8_splits_and_in_place_updates() {
        let mut vt = VtScreen::new(12, 80);
        // Ink emits `\x1b[1C` instead of literal spaces; split UTF-8 `ł` (0xc5 0x82) across chunks.
        let chunk1 = b"\x1b[2J\x1b[3;1H\xe2\x9d\xaf\x1b[1CZr\xc3\xb3b\x1b[1Crefactor\x1b[1Cmodu\xc5";
        let chunk2 = b"\x82u\x1b[1Cp\xc5\x82atno\xc5\x9bci";
        let s1 = vt.feed(chunk1);
        let s2 = vt.feed(chunk2);
        assert!(format!("{s1}{s2}").contains("Zrób refactor modułu płatności"));
        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Claude, &vt.text()).as_deref(),
            Some("Zrób refactor modułu płatności")
        );

        // In-place update overwriting the tail and erasing to EOL (`\x1b[K`).
        vt.feed(b"\x1b[3;17Hautoryzacji\x1b[K");
        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Claude, &vt.text()).as_deref(),
            Some("Zrób refactor autoryzacji")
        );
    }

    #[test]
    fn resolves_trusted_claude_work_dir_from_state_json() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let docs = home.join("Documents");
        let proj = home.join("projects/app");
        let dedicated = tmp.path().join("desk-voice-dictate");
        fs::create_dir_all(&docs).unwrap();
        fs::create_dir_all(&proj).unwrap();

        // When dedicated dir is trusted, prefer it directly (even creating it if needed).
        let json_with_dedicated = json!({
            "projects": {
                proj.display().to_string(): { "hasTrustDialogAccepted": true },
                dedicated.display().to_string(): { "hasTrustDialogAccepted": true }
            }
        })
        .to_string();
        assert_eq!(
            resolve_claude_work_dir_from_json(Some(&json_with_dedicated), &home, &dedicated),
            dedicated
        );

        // When dedicated dir is NOT trusted, pick an existing trusted non-TCC project folder.
        let json_without_dedicated = json!({
            "projects": {
                docs.display().to_string(): { "hasTrustDialogAccepted": true },
                proj.display().to_string(): { "hasTrustDialogAccepted": true },
                "/nonexistent/trusted": { "hasTrustDialogAccepted": true },
                dedicated.display().to_string(): { "hasTrustDialogAccepted": false }
            }
        })
        .to_string();
        assert_eq!(
            resolve_claude_work_dir_from_json(Some(&json_without_dedicated), &home, &dedicated),
            proj
        );

        // When state JSON is absent, fall back to dedicated dir.
        assert_eq!(
            resolve_claude_work_dir_from_json(None, &home, &dedicated),
            dedicated
        );
    }

    #[test]
    fn inspects_claude_and_agy_screens_without_false_positives() {
        // Words containing "rec" (like "recent" / "przeczytaj") must NOT falsely mark Claude recording.
        let claude_idle = "Claude Code v2.1.325\n❯ przeczytaj recent logs\n? for shortcuts";
        let f = inspect_screen(NativeDictateProvider::Claude, claude_idle, "");
        assert!(f.prompt_ready);
        assert!(!f.recording);
        assert!(!f.processing);
        assert!(!f.trust_dialog);

        let claude_rec = "Claude Code v2.1.325\n❯ Witaj\n  listening…  ? for shortcuts";
        let f2 = inspect_screen(NativeDictateProvider::Claude, claude_rec, "");
        assert!(f2.prompt_ready);
        assert!(f2.recording);

        let claude_proc = "Claude Code v2.1.325\n❯ Witaj\n  Voice: processing…";
        let f3 = inspect_screen(NativeDictateProvider::Claude, claude_proc, "");
        assert!(f3.processing);

        let claude_trust = "Trust this folder?\n ❯ No, exit\n   Yes, I trust this folder";
        let f4 = inspect_screen(NativeDictateProvider::Claude, claude_trust, "");
        assert!(f4.trust_dialog);
        assert!(!f4.prompt_ready);

        let agy_rec = "● Recording 00:02  enter or f5 to insert · esc to discard\n> Cześć\nGoogle AI · ? for shortcuts";
        let fa = inspect_screen(NativeDictateProvider::Antigravity, agy_rec, "");
        assert!(fa.prompt_ready);
        assert!(fa.recording);
        assert!(!fa.processing);

        let agy_fin = "Finishing up...\n> Cześć\nGoogle AI · ? for shortcuts";
        let fa2 = inspect_screen(NativeDictateProvider::Antigravity, agy_fin, "");
        assert!(fa2.processing);
    }

    /// Screens of Claude Code 2.1.325 on a computer where nobody has started it yet.
    const CHOICE_OF_LOOK: &str = "Welcome to Claude Code v2.1.325\n\n Let's get started.\n\nChoose the text style that looks best with your terminal\nTo change this later, run /theme\n\n  Auto (match terminal)\n❯ ✔ Dark mode\n  Light mode\n\n Syntax theme: Monokai Extended (ctrl+t to disable)";
    const SECURITY_NOTES: &str = "Welcome to Claude Code v2.1.325\n\n Security notes:\n\n1. Claude can make mistakes.\n2. Due to prompt injection risks, only use it with code you trust\n\nPress Enter to continue…";
    const SIGN_IN: &str = "Welcome to Claude Code v2.1.325\n\n Select login method:\n\n❯ 1. Claude account with subscription\n  2. Anthropic Console account";

    #[test]
    fn the_first_start_of_claude_is_left_to_the_person_and_said_at_once() {
        for screen in [CHOICE_OF_LOOK, SECURITY_NOTES, SIGN_IN] {
            let flags = inspect_screen(NativeDictateProvider::Claude, screen, "");
            // Ready would mean that Desk types there, and Enter would choose for the person.
            assert!(!flags.prompt_ready && !flags.trust_dialog, "{screen}");
            let said = claude_needs_person(screen).expect(screen);
            assert!(said.contains("pierwsze uruchomienie"), "{said}");
            assert_eq!(diagnose_cli_error(NativeDictateProvider::Claude, screen, "", None), Some(said));
        }
        let signed_out = claude_needs_person("Claude Code v2.1.325\n❯ \n  Not logged in · Run /login").unwrap();
        assert!(signed_out.contains("nie jest zalogowany"));
    }

    #[test]
    fn a_conversation_about_the_first_start_is_no_first_start() {
        let talk = format!("⏺ {SECURITY_NOTES}\n────\n❯ \n────\n  ? for shortcuts");
        assert_eq!(claude_needs_person(&talk), None);
        assert!(inspect_screen(NativeDictateProvider::Claude, &talk, "").prompt_ready);
        // The real composer right after the first screens, which the log still remembers.
        let ready = "Claude Code v2.1.325\n❯ \n  ? for shortcuts";
        assert!(inspect_screen(NativeDictateProvider::Claude, ready, SECURITY_NOTES).prompt_ready);
        assert_eq!(diagnose_cli_error(NativeDictateProvider::Claude, ready, SECURITY_NOTES, None), None);
    }

    #[test]
    fn diagnoses_cli_errors_and_ignores_benign_no_speech() {
        assert!(
            diagnose_cli_error(
                NativeDictateProvider::Claude,
                "Claude Code didn't start because this folder isn't trusted.",
                "",
                Some(1)
            )
            .unwrap()
            .contains("niezaufany")
        );
        assert!(
            diagnose_cli_error(
                NativeDictateProvider::Claude,
                "Voice mode requires a Claude.ai account. Please run /login to sign in.",
                "",
                None
            )
            .unwrap()
            .contains("/login")
        );
        assert!(
            diagnose_cli_error(
                NativeDictateProvider::Claude,
                "No speech detected.",
                "",
                None
            )
            .is_none()
        );
        assert!(
            diagnose_cli_error(
                NativeDictateProvider::Antigravity,
                "Voice dictation needs a permission your current sign-in does not carry.",
                "",
                None
            )
            .unwrap()
            .contains("agy login")
        );
    }

    #[test]
    fn parses_codex_provider_and_inspects_codex_screen_prompt_and_errors() {
        assert_eq!(
            NativeDictateProvider::parse("codex"),
            Some(NativeDictateProvider::Codex)
        );
        assert_eq!(
            NativeDictateProvider::parse("  CODEX "),
            Some(NativeDictateProvider::Codex)
        );
        assert_eq!(NativeDictateProvider::parse("local"), None);
        assert_eq!(NativeDictateProvider::Codex.as_str(), "codex");

        // Codex TUI prompt extraction (`›` marker, filtering placeholder/chrome, supporting multiline).
        let codex_placeholder = "\
Welcome to Codex v0.177.1\n\
› Ask Codex to do anything\n\
100% context left · ? for shortcuts\n";
        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Codex, codex_placeholder),
            None
        );

        let codex_prompt = concat!(
            "────────────────────────────────────────\n",
            "› Zrób refactor serwisu płatności w Desk 2.0 i sprawdź polskie znaki\n",
            "  ąćęłńóśźż przed wydaniem\n",
            "────────────────────────────────────────\n",
            "100% context left · ? for shortcuts\n",
        );
        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Codex, codex_prompt).as_deref(),
            Some("Zrób refactor serwisu płatności w Desk 2.0 i sprawdź polskie znaki ąćęłńóśźż przed wydaniem")
        );

        let codex_inline_chrome = "› Dodaj testy dla Codex /voice stop  100% context left";
        assert_eq!(
            extract_prompt_text(NativeDictateProvider::Codex, codex_inline_chrome).as_deref(),
            Some("Dodaj testy dla Codex")
        );

        // Codex screen status inspection.
        let idle = inspect_screen(NativeDictateProvider::Codex, codex_placeholder, "");
        assert!(idle.prompt_ready);
        assert!(!idle.trust_dialog);
        assert!(!idle.recording);
        assert!(!idle.processing);

        let trust = inspect_screen(
            NativeDictateProvider::Codex,
            "Do you trust the contents of this directory?\n› Yes, continue\n  No, quit",
            "",
        );
        assert!(trust.trust_dialog);
        assert!(!trust.prompt_ready);

        let active_voice = inspect_screen(
            NativeDictateProvider::Codex,
            "Voice conversation started.\nvoice  mute  /voice stop\n› Ask Codex to do anything\n? for shortcuts",
            "",
        );
        assert!(active_voice.recording);

        let transcribing = inspect_screen(
            NativeDictateProvider::Codex,
            "Transcribing...\n› Ask Codex to do anything\n? for shortcuts",
            "",
        );
        assert!(transcribing.processing);

        // Codex CLI error diagnosis.
        assert!(
            diagnose_cli_error(
                NativeDictateProvider::Codex,
                "Sign in with ChatGPT to use voice chat.",
                "",
                None
            )
            .unwrap()
            .contains("codex login")
        );
        assert!(
            diagnose_cli_error(
                NativeDictateProvider::Codex,
                "AVAS realtime calls require conversational realtime",
                "",
                None
            )
            .unwrap()
            .contains("nie jest dostępny")
        );
        assert!(
            diagnose_cli_error(
                NativeDictateProvider::Codex,
                "Rate limit exceeded",
                "",
                None
            )
            .unwrap()
            .contains("Limit konta Codex")
        );
        assert!(
            diagnose_cli_error(
                NativeDictateProvider::Codex,
                "No speech detected.",
                "",
                None
            )
            .is_none()
        );
    }

    #[test]
    fn parses_codex_auth_url_wav_multipart_and_transcribe_responses() {
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(
            json!({
                "exp": 1_900_000_000u64,
                "https://api.openai.com/auth": {
                    "chatgpt_account_id": "acct-jwt-123",
                    "chatgpt_plan_type": "plus"
                }
            })
            .to_string(),
        );
        let jwt = format!("eyJhbGciOiJub25lIn0.{payload}.sig");

        let auth_json = json!({
            "auth_mode": "chatgpt",
            "OPENAI_API_KEY": null,
            "tokens": {
                "access_token": jwt,
                "account_id": "acct-explicit-456"
            }
        })
        .to_string();
        let parsed = parse_codex_auth_json(&auth_json).unwrap();
        assert_eq!(parsed.account_id.as_deref(), Some("acct-explicit-456"));
        assert_eq!(parsed.exp_secs, Some(1_900_000_000));
        assert!(!parsed.is_fedramp);

        // Falls back to JWT chatgpt_account_id when top-level account_id is absent.
        let auth_jwt_only = json!({
            "auth_mode": "chatgpt",
            "tokens": { "access_token": jwt }
        })
        .to_string();
        let parsed2 = parse_codex_auth_json(&auth_jwt_only).unwrap();
        assert_eq!(parsed2.account_id.as_deref(), Some("acct-jwt-123"));

        // Rejects API-key-only auth clearly (subscription dictation requires ChatGPT OAuth).
        let api_key_auth = json!({
            "auth_mode": "api_key",
            "OPENAI_API_KEY": "sk-test-only"
        })
        .to_string();
        assert!(
            parse_codex_auth_json(&api_key_auth)
                .unwrap_err()
                .contains("codex login")
        );

        // Endpoint URL resolution (default, FedRAMP, custom config.toml).
        assert_eq!(
            resolve_codex_transcribe_url(None, false),
            "https://chatgpt.com/backend-api/transcribe"
        );
        assert_eq!(
            resolve_codex_transcribe_url(None, true),
            "https://gov.chatgpt.com/backend-api/transcribe"
        );
        assert_eq!(
            resolve_codex_transcribe_url(
                Some("chatgpt_base_url = \"https://chatgpt.com/backend-api/\""),
                false
            ),
            "https://chatgpt.com/backend-api/transcribe"
        );

        // WAV encoding & Codex multipart wire format.
        let wav = encode_wav_pcm16_mono(&[0.0, 0.5, -0.5, 1.0], 16_000);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(wav.len(), 44 + 8);

        let multipart = build_codex_transcribe_multipart(&wav, "test-boundary");
        let as_str = String::from_utf8_lossy(&multipart);
        assert!(as_str.starts_with("--test-boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n"));
        assert!(as_str.ends_with("\r\n--test-boundary--\r\n"));

        // Verbatim response parsing & HTTP error diagnosis.
        assert_eq!(
            parse_codex_transcribe_response(r#"{"text":"  Cześć, przetestuj Desk 2.0!  "}"#)
                .unwrap(),
            "Cześć, przetestuj Desk 2.0!"
        );
        assert!(diagnose_codex_http_error(401, "").contains("codex login"));
        assert!(diagnose_codex_http_error(429, "").contains("Limit konta Codex"));
        assert!(diagnose_codex_http_error(503, "").contains("HTTP 503"));

        // App-server account/read refresh validation.
        assert!(
            parse_codex_account_read_response(&json!({
                "id": 2,
                "result": { "account": { "type": "chatgpt", "planType": "plus" } }
            }))
            .is_ok()
        );
        assert!(
            parse_codex_account_read_response(&json!({
                "id": 2,
                "result": { "account": { "type": "apiKey" } }
            }))
            .unwrap_err()
            .contains("codex login")
        );

        // CODEX_HOME resolution.
        let home = PathBuf::from("/Users/test");
        assert_eq!(
            codex_home_dir(
                &home,
                &[("CODEX_HOME".into(), "/Users/test/.codex-work".into())]
            ),
            PathBuf::from("/Users/test/.codex-work")
        );
    }

    #[cfg(unix)]
    #[test]
    fn codex_words_checked_blocks_non_openai_urls_and_respects_cancel_before_post_and_401_retry() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::os::unix::fs::PermissionsExt;

        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let codex_home = home.join(".codex");
        std::fs::create_dir_all(&codex_home).unwrap();

        // Build a synthetic JWT expiring far in the future so pre-POST refresh isn't triggered,
        // only 401 refresh would be triggered if cancellation didn't stop it.
        let future_exp = unix_now_secs() + 3600;
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(format!(r#"{{"exp":{future_exp}}}"#));
        let fake_jwt = format!("eyJhbGciOiJub25lIn0.{payload}.sig");
        std::fs::write(
            codex_home.join("auth.json"),
            serde_json::json!({
                "tokens": { "access_token": fake_jwt, "account_id": "acct-test" }
            })
            .to_string(),
        )
        .unwrap();

        // Fake `codex` binary that records if refresh was ever invoked.
        let refresh_marker = tmp.path().join("refresh-invoked");
        let fake_bin = tmp.path().join("fake-codex");
        std::fs::write(
            &fake_bin,
            format!(
                "#!/bin/sh\necho invoked > '{}'\nexit 0\n",
                refresh_marker.display()
            ),
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        // Start a local mock HTTP server that returns 401 and flips `allow_flag` to false on hit #1.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();

        std::fs::write(
            codex_home.join("config.toml"),
            format!("chatgpt_base_url = \"http://127.0.0.1:{port}/backend-api\"\n"),
        )
        .unwrap();

        let wav = encode_wav_pcm16_mono(&vec![0.1f32; 1600], 16_000);
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let allow_flag = Arc::new(AtomicBool::new(true));
        let stop_server = Arc::new(AtomicBool::new(false));
        let srv_hits = hits.clone();
        let srv_allow = allow_flag.clone();
        let srv_stop = stop_server.clone();
        let srv = std::thread::spawn(move || {
            while !srv_stop.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                        let mut buf = [0u8; 4096];
                        let _ = stream.read(&mut buf);
                        srv_hits.fetch_add(1, Ordering::SeqCst);
                        // Revoke consent / end call right as 401 arrives!
                        srv_allow.store(false, Ordering::Release);
                        let _ = stream.write_all(
                            b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
                        );
                        let _ = stream.flush();
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(_) => break,
                }
            }
        });

        // 1. Point 4: with `require_openai_host = true`, non-OpenAI URL (even localhost!) is rejected
        // with zero HTTP requests and zero Codex spawns.
        let err = codex_words_checked(&fake_bin, &home, &[], &wav, &|| true, true).unwrap_err();
        assert!(err.contains("spoza OpenAI"), "unexpected error: {err}");
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        assert!(!refresh_marker.exists());

        // 2. Point 2: cancelled BEFORE first POST -> zero HTTP requests!
        let err = codex_words_checked(&fake_bin, &home, &[], &wav, &|| false, false).unwrap_err();
        assert!(err.contains("Anulowano"), "unexpected error: {err}");
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        assert!(!refresh_marker.exists());

        // 3. Point 2: cancelled right after HTTP 401 -> NO auth refresh and NO retry POST!
        allow_flag.store(true, Ordering::Release);
        let flag_ref = allow_flag.clone();
        let err = codex_words_checked(
            &fake_bin,
            &home,
            &[],
            &wav,
            &move || flag_ref.load(Ordering::Acquire),
            false,
        )
        .unwrap_err();
        assert!(err.contains("Anulowano"), "unexpected error: {err}");
        assert_eq!(hits.load(Ordering::SeqCst), 1, "must not retry after 401 when cancelled");
        assert!(!refresh_marker.exists(), "must not refresh auth after 401 when cancelled");

        stop_server.store(true, Ordering::Release);
        let _ = srv.join();
    }
}
