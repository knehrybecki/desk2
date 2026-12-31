//! Live conversation runtime: Local stays on the existing mic/STT/TTS path.
//! Paid engines open their own sockets and fall back to Local without dropping history.

use super::engine::{
    availability_from_keys, claude_tool_result, fallback_after_failure, gemini_setup,
    gemini_tool_response, network_online, openai_session_update, openai_tool_result_event,
    parse_claude_tool_uses, parse_gemini_tool_calls, parse_openai_tool_call,
    round_trip, save_choice, status, CostCounter, EngineChoice, EngineHub, EngineId, EngineStatus,
    FailReason, LiveConversation, VoiceTools,
};
use super::playback::{f32_to_pcm16_le, resample, OutputSource, Playback};
use super::tools::{computer_control_present, DeskVoiceTools};
use base64::Engine as _;
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use futures_util::{SinkExt, StreamExt};
use super::claude_live::{self, Failed, Outcome, Terminal};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    mpsc, Arc, Mutex,
};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio_websockets::{ClientBuilder, Message};

const OPENAI_URL: &str = "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1";
const GEMINI_URL: &str = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const CLAUDE_URL: &str = "https://api.anthropic.com/v1/messages";
const CLAUDE_MODEL: &str = "claude-sonnet-5-5";
const CLAUDE_VERSION: &str = "2026-10-21";

pub struct LiveHub {
    running: AtomicBool,
    session_gen: AtomicU64,
    stop: Mutex<Option<Arc<AtomicBool>>>,
    done: Mutex<Option<Arc<AtomicBool>>>,
    pty_tx: Mutex<Option<mpsc::Sender<String>>>,
    conversation: Mutex<LiveConversation>,
    claude_history: Mutex<Vec<Value>>,
}

impl LiveHub {
    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::Acquire)
    }
}

impl Default for LiveHub {
    fn default() -> Self {
        Self {
            running: AtomicBool::new(false),
            session_gen: AtomicU64::new(0),
            stop: Mutex::new(None),
            done: Mutex::new(None),
            pty_tx: Mutex::new(None),
            conversation: Mutex::new(LiveConversation::start(EngineId::Local)),
            claude_history: Mutex::new(Vec::new()),
        }
    }
}

impl Drop for LiveHub {
    fn drop(&mut self) {
        self.running.store(false, Ordering::Release);
        *self.pty_tx.lock().unwrap_or_else(|e| e.into_inner()) = None;
        if let Some(stop) = self.stop.lock().unwrap_or_else(|e| e.into_inner()).take() {
            stop.store(true, Ordering::Release);
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PtyVoiceKind {
    Antigravity,
    Codex,
    Claude,
}

impl PtyVoiceKind {
    fn engine_id(self) -> EngineId {
        match self {
            Self::Antigravity => EngineId::Gemini,
            Self::Codex => EngineId::Openai,
            Self::Claude => EngineId::Claude,
        }
    }

    fn engine_str(self) -> &'static str {
        match self {
            Self::Antigravity => "gemini",
            Self::Codex => "openai",
            Self::Claude => "claude",
        }
    }
}

fn strip_ansi_bytes(raw: &[u8]) -> String {
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == 0x1b {
            i += 1;
            if i < raw.len() && raw[i] == b'[' {
                i += 1;
                while i < raw.len() && !(0x40..=0x7e).contains(&raw[i]) {
                    i += 1;
                }
                if i < raw.len() {
                    i += 1;
                }
            } else if i < raw.len() && raw[i] == b']' {
                i += 1;
                while i < raw.len() && raw[i] != 0x07 && !(raw[i] == 0x1b && i + 1 < raw.len() && raw[i + 1] == b'\\') {
                    i += 1;
                }
                if i < raw.len() {
                    i += if raw[i] == 0x07 { 1 } else { 2 };
                }
            } else if i < raw.len() {
                i += 1;
            }
            continue;
        }
        out.push(raw[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_antigravity_voice_error(line_lower: &str, voice_started: bool) -> bool {
    // Ignore the normal startup help banner ("f6 mutes the microphone; Esc on an empty prompt hangs up.")
    // and the pre-login splash ("Welcome to the Antigravity CLI. You are currently not signed in.").
    if line_lower.contains("f6 mute")
        || line_lower.contains("started voice chat")
        || line_lower.contains("welcome to the antigravity cli")
    {
        return false;
    }
    line_lower.contains("voice chat isn't available")
        || line_lower.contains("voice isn't available")
        || line_lower.contains("isn't available")
        || line_lower.contains("failed to start voice")
        || line_lower.contains("microphone permission")
        || line_lower.contains("no microphone")
        || line_lower.contains("unable to access microphone")
        || line_lower.contains("permission denied")
        || (voice_started && line_lower.contains("not signed in"))
}

fn sanitize_pty_status_text(raw: &str) -> String {
    // Drop any stray SGR/CSI fragment cut across a read() boundary (e.g. `6;134;251m`)
    // as well as box-drawing / block-element ASCII art (`▀▄█─│`) and control characters.
    let mut s = raw.trim();
    if let Some(m_idx) = s.find('m') {
        let prefix = &s[..m_idx];
        if !prefix.is_empty()
            && prefix.len() <= 24
            && prefix.bytes().all(|b| b.is_ascii_digit() || b == b';' || b == b'?' || b == b'[')
        {
            s = s[m_idx + 1..].trim();
        }
    }
    s.chars()
        .filter(|&c| {
            !c.is_control() && !('\u{2500}'..='\u{259F}').contains(&c)
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Parse Antigravity PTY output into the latest live voice UI status.
/// Scans line-by-line so later updates in a multi-line chunk win over earlier banners.
fn parse_antigravity_pty_status(clean: &str, voice_started: bool) -> Option<(&'static str, String)> {
    let mut latest: Option<(&'static str, String)> = None;
    let mut started = voice_started;
    for raw_line in clean.lines() {
        let line = sanitize_pty_status_text(raw_line);
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.contains("started voice chat") || lower.contains("live ") {
            started = true;
        }
        if is_antigravity_voice_error(&lower, started) {
            let msg = if line.len() > 8 {
                line
            } else {
                "Błąd uruchamiania głosu Antigravity".to_string()
            };
            latest = Some(("muted", msg));
            continue;
        }
        if let Some(idx) = line.find("You:") {
            let heard = sanitize_pty_status_text(
                line[idx + 4..]
                    .split('·')
                    .next()
                    .unwrap_or(""),
            );
            if !heard.is_empty() {
                latest = Some(("listening", format!("Ty: {heard}")));
                continue;
            }
        }
        if lower.contains("· speaking")
            || lower.starts_with("speaking")
            || (lower.contains("speaking") && lower.contains("f6 mute"))
        {
            latest = Some(("speaking", "Mówi Antigravity (Gemini Live)…".into()));
        } else if lower.contains("· thinking")
            || lower.contains("· generating")
            || lower.starts_with("thinking")
            || lower.starts_with("generating")
        {
            latest = Some(("thinking", "Antigravity myśli…".into()));
        } else if lower.contains("· muted")
            || lower.contains("microphone muted")
            || lower.contains("mic muted")
            || lower.starts_with("muted")
        {
            latest = Some(("muted", "Mikrofon wyciszony".into()));
        } else if lower.contains("listening") || lower.contains("started voice chat") {
            latest = Some(("listening", "Słucham, mów teraz".into()));
        }
    }
    latest
}

fn is_claude_rule_line(line: &str) -> bool {
    let t = line.trim();
    t.chars().count() >= 10 && t.chars().all(|c| matches!(c, '─' | '━' | '═' | '-' | '_'))
}

fn is_claude_tool_header(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() {
        return true;
    }
    let lower = t.to_ascii_lowercase();
    if lower.starts_with("rec")
        || lower.starts_with("recording")
        || lower.starts_with("listening")
        || lower.contains("(mcp)")
        || lower.starts_with("desk - ")
        || lower.starts_with("desk:")
    {
        return true;
    }
    // Standard Claude Code tool headers: `Read(...)`, `Bash(...)`, `Edit(...)`, `Write(...)`, etc.
    for prefix in [
        "read(",
        "edit(",
        "write(",
        "bash(",
        "grep(",
        "glob(",
        "update(",
        "task(",
        "agent(",
        "toolsearch(",
        "webfetch(",
        "websearch(",
        "notebookedit(",
    ] {
        if lower.starts_with(prefix) {
            return true;
        }
    }
    false
}

/// Claude Code's own progress line (`● Hyperspacing… (running UserPromptSubmit hooks… 2/8 · 0s)`). With reduced
/// motion it starts with the same dot as an answer.
fn is_claude_progress(text: &str) -> bool {
    let Some((verb, rest)) = text.trim().split_once('…') else { return false };
    let words = verb.split_whitespace().count();
    let rest = rest.trim();
    (1..=3).contains(&words)
        && (rest.starts_with('(') || (rest.is_empty() && verb.split_whitespace().next().is_some_and(|w| w.ends_with("ing"))))
}

/// A hook of the person or their company refused the question: the first sentence of its reason.
/// Claude Code puts the question back into the box, so sending it again would only go round in circles.
pub(super) fn claude_blocked_by_hook(screen: &str) -> Option<String> {
    let mut lines = screen.lines().map(str::trim);
    lines.find(|l| l.ends_with("UserPromptSubmit operation blocked by hook:"))?;
    let mut reason = String::new();
    let mut in_command = false;
    for line in lines {
        if line.is_empty() || is_claude_rule_line(line) || line.starts_with('❯') {
            break;
        }
        // `[sh "/path/of/the/hook.sh"]:` comes before the reason and may wrap.
        if reason.is_empty() && (in_command || line.starts_with('[')) {
            in_command = !line.contains("]:");
            continue;
        }
        if !reason.is_empty() {
            reason.push(' ');
        }
        reason.push_str(line);
        if line.ends_with(['.', ':']) || reason.chars().count() > 240 {
            break;
        }
    }
    Some(reason.trim_end_matches(':').to_string())
}

pub(super) fn refused_by_hook(reason: &str, folder: &std::path::Path) -> String {
    let folder = folder.display();
    tr!(
        format!("Zabezpieczenie Claude Code nie przepuściło pytania. {reason}. Folder: {folder}"),
        format!("A Claude Code hook refused the question. {reason}. Folder: {folder}")
    )
}

/// `--model` for the session behind a conversation; without a usable name Claude Code decides, as before.
pub(super) fn claude_model_args(model: Option<&str>) -> Vec<String> {
    let model = model.map(str::trim).filter(|m| crate::chat::valid_model(m));
    model.map(|m| vec!["--model".into(), m.into()]).unwrap_or_default()
}

/// Extract the latest assistant prose reply (`⏺ ...` / `● ...`) printed above Claude Code's
/// bottom composer box, ignoring MCP/tool call headers and TUI chrome.
pub(crate) fn extract_latest_claude_reply(screen: &str) -> Option<String> {
    let lines: Vec<&str> = screen.lines().collect();
    // Locate the composer's top horizontal border (the last border that sits above `❯`).
    let composer_top = lines
        .iter()
        .rposition(|l| {
            let t = l.trim_start();
            t.starts_with('❯') && !t.to_ascii_lowercase().contains("no, exit")
        })
        .and_then(|prompt_idx| {
            (0..prompt_idx)
                .rev()
                .find(|&r| is_claude_rule_line(lines[r]))
        })
        .unwrap_or(lines.len());

    let mut latest: Option<String> = None;
    let mut i = 0;
    while i < composer_top {
        let trimmed = lines[i].trim_start();
        let rest = trimmed
            .strip_prefix('⏺')
            .or_else(|| trimmed.strip_prefix('●'));
        if let Some(first_raw) = rest {
            let first = sanitize_pty_status_text(first_raw);
            if !first.is_empty() && !is_claude_tool_header(&first) && !is_claude_progress(&first) {
                let mut parts = vec![first];
                let mut j = i + 1;
                while j < composer_top {
                    let next_raw = lines[j];
                    let next_trim = next_raw.trim();
                    if next_trim.is_empty()
                        || is_claude_rule_line(next_trim)
                        || next_trim.starts_with('⏺')
                        || next_trim.starts_with('●')
                        || next_trim.starts_with('❯')
                        || next_trim.starts_with('⎿')
                        || next_trim.starts_with('✻')
                        || next_trim.starts_with('✶')
                        || next_trim.starts_with('✽')
                    {
                        break;
                    }
                    let clean_cont = sanitize_pty_status_text(next_trim);
                    if clean_cont.is_empty() {
                        break;
                    }
                    parts.push(clean_cont);
                    j += 1;
                }
                let joined = parts.join(" ");
                if joined.chars().count() >= 2 {
                    latest = Some(joined);
                }
                i = j;
                continue;
            }
        }
        i += 1;
    }
    latest
}

/// Text waiting in Claude Code's composer box. Messages already sent keep the same `❯` marker above it,
/// so only the last prompt line and its frame count.
fn claude_composer_text(screen: &str) -> Option<String> {
    let lines: Vec<&str> = screen.lines().collect();
    let prompt = lines.iter().rposition(|l| l.trim_start().starts_with('❯'))?;
    let top = (0..prompt).rev().find(|&r| is_claude_rule_line(lines[r])).unwrap_or(prompt);
    let bottom = (prompt + 1..lines.len())
        .find(|&r| is_claude_rule_line(lines[r]))
        .map_or(lines.len(), |r| r + 1);
    super::native_dictate::extract_prompt_text(
        super::native_dictate::NativeDictateProvider::Claude,
        &lines[top..bottom].join("\n"),
    )
}

#[derive(Debug, PartialEq, Eq)]
enum SubmitStep {
    Wait,
    Send,
    Listen,
}

/// After the speaker pauses, Desk stops holding Space and Claude Code finishes the transcript.
/// Its own `autoSubmit` skips transcripts under three words, so Desk sends them itself.
fn claude_submit_step(since_release: Duration, transcribing: bool, has_text: bool) -> SubmitStep {
    // Claude Code ends the recording 200 ms after the last Space.
    const RELEASED: Duration = Duration::from_millis(450);
    const EMPTY: Duration = Duration::from_millis(2500);
    const GIVE_UP: Duration = Duration::from_secs(8);
    if since_release < RELEASED || (transcribing && since_release < GIVE_UP) {
        SubmitStep::Wait
    } else if has_text {
        SubmitStep::Send
    } else if since_release < EMPTY {
        SubmitStep::Wait
    } else {
        SubmitStep::Listen
    }
}

// The session that receives orders and notes is identified by Desk, never by
// this path. In particular a peer's path must not be probed on this machine.
fn resolve_voice_cwd(kind: PtyVoiceKind, requested: Option<PathBuf>, support: &std::path::Path) -> Result<PathBuf, String> {
    if kind != PtyVoiceKind::Claude && let Some(path) = requested.filter(|p| p.is_dir()) {
        return Ok(path);
    }
    let dir = support.join("rozmowa").join("voice");
    std::fs::create_dir_all(&dir).map_err(|e| format!("{} {e}", tr!("Nie można otworzyć folderu rozmowy.", "Could not open the voice folder.")))?;
    if dir.is_symlink() || dir.join(".mcp.json").exists() || dir.join(".claude").exists() || dir.join("CLAUDE.md").exists() {
        return Err(tr!("Folder rozmowy zawiera obcą konfigurację.", "The voice folder contains an unexpected configuration.").into());
    }
    Ok(dir)
}

/// How loud the person speaks, for the light of the conversation. The command line tool has its own microphone
/// stream and does not tell, so Desk opens a second one; it only measures, and nothing of it is kept or sent.
pub(super) struct VoiceMeter {
    wanted: Arc<AtomicBool>,
    over: Arc<AtomicBool>,
}

/// On Linux, PipeWire and PulseAudio share the microphone cleanly across processes;
/// only bare hardware ALSA without a sound server is exclusive.
fn linux_has_shared_audio_from(
    xdg_runtime: Option<&std::path::Path>,
    pulse_server: Option<&str>,
) -> bool {
    if pulse_server.is_some_and(|v| !v.trim().is_empty()) {
        return true;
    }
    if let Some(dir) = xdg_runtime {
        return dir.join("pipewire-0").exists() || dir.join("pulse").join("native").exists();
    }
    false
}

fn linux_has_shared_audio() -> bool {
    let xdg = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
    let pulse = std::env::var("PULSE_SERVER").ok();
    linux_has_shared_audio_from(xdg.as_deref(), pulse.as_deref())
}

impl VoiceMeter {
    /// `transcribes`: the assistant's program does not show what the person said, so Desk has to know it itself.
    pub(super) fn start(app: &AppHandle, transcribes: bool) -> Self {
        let meter = Self { wanted: Arc::new(AtomicBool::new(false)), over: Arc::new(AtomicBool::new(false)) };
        // Raw ALSA without PipeWire/PulseAudio may give the microphone to one program only.
        if !cfg!(target_os = "linux") || linux_has_shared_audio() {
            let (app, wanted, over) = (app.clone(), meter.wanted.clone(), meter.over.clone());
            let _ = std::thread::Builder::new()
                .name("voice-live-meter".into())
                .spawn(move || Self::run(&app, transcribes, &wanted, &over));
        }
        meter
    }

    /// Off while muted: then the microphone must really be closed.
    pub(super) fn listen(&self, on: bool) {
        self.wanted.store(on, Ordering::Release);
    }

    fn run(app: &AppHandle, transcribes: bool, wanted: &AtomicBool, over: &AtomicBool) {
        while !over.load(Ordering::Acquire) {
            if !wanted.load(Ordering::Acquire) {
                std::thread::sleep(Duration::from_millis(60));
                continue;
            }
            // Without a measure the light only moves by itself: no reason to disturb the conversation with an error.
            #[cfg(target_os = "macos")]
            if super::mic::permission().is_err() {
                return;
            }
            let (tx, rx) = mpsc::sync_channel(12);
            let gate = Arc::new(super::transcription_flow::CaptureGate::default());
            let Ok((stream, rate)) = super::mic::open_input_stream(tx, gate) else { return };
            if stream.play().is_err() {
                return;
            }
            let mut ear = Ear::new(rate, transcribes);
            let mut next = std::time::Instant::now();
            while wanted.load(Ordering::Acquire) && !over.load(Ordering::Acquire) {
                let block = match rx.recv_timeout(Duration::from_millis(60)) {
                    Ok(Ok(frame)) => frame.data,
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Ok(Err(_)) | Err(mpsc::RecvTimeoutError::Disconnected) => return,
                };
                ear.hear(app, block);
                let now = std::time::Instant::now();
                if now >= next {
                    next = now + Duration::from_millis(50);
                    crate::freefall::emit_ui(app, "voice://level", loudness(&block));
                }
            }
        }
    }
}

impl Drop for VoiceMeter {
    fn drop(&mut self) {
        self.over.store(true, Ordering::Release);
    }
}

/// Notices when the person begins and ends a sentence, for the remarks of a session (`remarks.rs`).
struct Ear {
    vad: super::vad::Vad,
    rate: u32,
    transcribes: bool,
}

impl Ear {
    /// Commands are this short, together with the sound kept from before them.
    const COMMAND_SECS: usize = 4;

    fn new(rate: u32, transcribes: bool) -> Self {
        Self { vad: super::vad::Vad::new(rate), rate, transcribes }
    }

    fn hear(&mut self, app: &AppHandle, block: super::vad::Block) {
        if !crate::remarks::listens(app) {
            return;
        }
        let before = self.vad.hearing();
        let (_, said) = self.vad.push(block);
        match (before, self.vad.hearing()) {
            (false, true) => crate::remarks::speech_began(app),
            (true, false) => crate::remarks::speech_ended(app, said.is_some()),
            _ => {}
        }
        let short = said.filter(|audio| self.transcribes && audio.len() <= self.rate as usize * Self::COMMAND_SECS);
        if let Some(audio) = short
            && super::stt::Stt::has_local_model(app)
        {
            let (app, rate) = (app.clone(), self.rate);
            let _ = std::thread::Builder::new().name("remark-words".into()).spawn(move || {
                let audio = super::mic::prepare_stt_audio(&audio, rate);
                if let Ok(text) = app.state::<super::stt::Stt>().transcribe_pcm(&app, audio) {
                    crate::remarks::heard(&app, &text);
                }
            });
        }
    }
}

/// `VoiceLevelEvent`: an ordinary voice near the Mac comes to about 0.08 RMS.
fn loudness(block: &[f32]) -> Value {
    let rms = (block.iter().map(|s| s * s).sum::<f32>() / block.len().max(1) as f32).sqrt();
    json!({ "level": (rms / 0.08).clamp(0.0, 1.0), "rms": rms, "muted": false })
}

#[allow(clippy::too_many_arguments)]
fn run_pty_voice(
    app: AppHandle,
    kind: PtyVoiceKind,
    bin: PathBuf,
    requested_cwd: Option<PathBuf>,
    model: Option<String>,
    wants: super::live_start::Wants,
    stop: Arc<AtomicBool>,
    input_rx: mpsc::Receiver<String>,
) -> Result<(), Failed> {
    if super::mic::is_denied() {
        return Err(Failed::Setup(tr!("Włącz dostęp do mikrofonu w ustawieniach systemowych.", "Allow microphone access in system settings.").into()));
    }
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let cwd = resolve_voice_cwd(kind, requested_cwd, &crate::env::support_dir())?;
    // Attach a live Desk MCP lease (including `open_session`, `focus_session`, `list_projects`,
    // `list_sessions`, `desk_state`, and `computer_control`) so native background voice sessions
    // operate directly INSIDE Desk with zero API keys.
    let agent = match kind {
        PtyVoiceKind::Antigravity => "gemini",
        PtyVoiceKind::Codex => "codex",
        PtyVoiceKind::Claude => "claude",
    };
    let start = super::live_start::begin(&app, agent, kind.engine_str(), &cwd, &home, &wants);
    let mut args: Vec<String> = Vec::new();
    if let Some((chat_mcp, _)) = &start.lease {
        args.extend(chat_mcp.args.iter().cloned());
    }
    match kind {
        PtyVoiceKind::Antigravity => {
            args.extend(super::live_start::antigravity_args().into_iter().map(String::from));
        }
        PtyVoiceKind::Codex => {
            args.extend(start.brief.codex_args());
        }
        PtyVoiceKind::Claude => {
            // Full access where the company's policy allows it, otherwise "auto", as for every session.
            args.extend(crate::agents::claude_full().split(' ').map(String::from));
            args.extend(claude_model_args(model.as_deref()));
            args.extend(start.brief.claude_args());
        }
    }
    let mut cmd = super::live_start::voice_pty_command(&bin, &args, &cwd, &home);
    if let Some((chat_mcp, _)) = &start.lease {
        for (k, v) in &chat_mcp.env {
            cmd.env(k, v);
        }
    }
    let mut claude = None;
    match kind {
        PtyVoiceKind::Antigravity => {}
        PtyVoiceKind::Codex => {
            for (k, v) in super::native_dictate::best_codex_env() {
                cmd.env(k, v);
            }
        }
        PtyVoiceKind::Claude => {
            claude = Some(claude_live::Session::configure(&mut cmd, &home));
            cmd.env("DISABLE_AUTOUPDATER", "1");
        }
    }

    if stop.load(Ordering::Acquire) {
        return Ok(());
    }
    let (mut term, mut reader) = Terminal::spawn(cmd, 40, 120)?;
    let writer = term.writer.clone();
    let call_screen = term.screen.clone();
    let dictating = Arc::new(AtomicBool::new(false));
    let reader_dictating = dictating.clone();
    let ready = Arc::new(AtomicBool::new(false));
    let shortcuts_seen = Arc::new(AtomicBool::new(false));
    let voice_started = Arc::new(AtomicBool::new(false));
    let voice_listening = Arc::new(AtomicBool::new(false));
    let claude_warming = Arc::new(AtomicBool::new(false));
    let claude_busy = Arc::new(AtomicBool::new(false));
    let claude_prompt_state = Arc::new(Mutex::new((String::new(), Option::<std::time::Instant>::None)));
    let claude_reply_state = Arc::new(Mutex::new((String::new(), Option::<std::time::Instant>::None)));
    let fatal_error = Arc::new(Mutex::new(Option::<String>::None));
    let reader_ready = ready.clone();
    let reader_shortcuts = shortcuts_seen.clone();
    let reader_started = voice_started.clone();
    let reader_listening = voice_listening.clone();
    let reader_claude_warming = claude_warming.clone();
    let reader_claude_busy = claude_busy.clone();
    let claude_transcribing = Arc::new(AtomicBool::new(false));
    let reader_claude_transcribing = claude_transcribing.clone();
    let reader_claude_prompt = claude_prompt_state.clone();
    let reader_claude_reply = claude_reply_state.clone();
    let reader_fatal = fatal_error.clone();
    let reader_stop = stop.clone();
    let reader_writer = writer.clone();
    let reader_app = app.clone();
    let engine_name = kind.engine_str();
    let log_path = crate::env::support_dir().join("voice-live-pty.log");
    if kind != PtyVoiceKind::Claude {
        let _ = std::fs::write(&log_path, format!("=== start {engine_name} ===\n"));
    }
    let reader_cwd = cwd.clone();
    let _reader_thread = std::thread::Builder::new()
        .name("voice-live-pty-rx".into())
        .spawn(move || {
            let mut buf = [0u8; 4096];
            let mut last_state = String::new();
            let mut acc_lower = String::new();
            let mut vt = super::native_dictate::VtScreen::new(40, 120);
            let mut vt_log = String::new();
            while !reader_stop.load(Ordering::Acquire) {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = &buf[..n];
                        let clean = if kind == PtyVoiceKind::Antigravity {
                            if chunk.windows(4).any(|w| w == b"\x1b[6n")
                                && let Ok(mut w) = reader_writer.lock()
                            {
                                let _ = w.write_all(b"\x1b[1;1R");
                                let _ = w.flush();
                            }
                            strip_ansi_bytes(chunk)
                        } else {
                            let s = vt.feed(chunk);
                            if chunk.windows(4).any(|w| w == b"\x1b[6n")
                                && let Ok(mut w) = reader_writer.lock()
                            {
                                let (row, col) = vt.cursor_pos_1based();
                                let _ = write!(w, "\x1b[{row};{col}R");
                                let _ = w.flush();
                            }
                            s
                        };
                        // One VT and one child for the entire call, including fallback.
                        // Never copy the call's transcript into the PTY diagnostic log.
                        if kind == PtyVoiceKind::Claude && !reader_dictating.load(Ordering::Acquire) {
                            *call_screen.lock().unwrap_or_else(|e| e.into_inner()) = vt.text();
                            continue;
                        }
                        if kind != PtyVoiceKind::Claude && let Ok(mut f) = std::fs::OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(&log_path)
                        {
                            let _ = f.write_all(clean.as_bytes());
                        }
                        if !clean.is_empty() {
                            vt_log.push_str(&clean);
                            if vt_log.len() > 16_384 {
                                let mut cut = vt_log.len() - 8192;
                                while cut < vt_log.len() && !vt_log.is_char_boundary(cut) {
                                    cut += 1;
                                }
                                vt_log.drain(..cut);
                            }
                        }
                        let lower = clean.to_ascii_lowercase();
                        acc_lower.push_str(&lower);
                        if acc_lower.len() > 8192 {
                            let mut cut = acc_lower.len() - 4096;
                            while cut < acc_lower.len() && !acc_lower.is_char_boundary(cut) {
                                cut += 1;
                            }
                            acc_lower.drain(..cut);
                        }
                        match kind {
                            PtyVoiceKind::Antigravity => {
                                // Prefer waiting until post-login Mendel flags (`auto ·` / `google ai`) finish loading
                                // so `/voice live` isn't typed during the auth/config redraw.
                                if acc_lower.contains("auto ·")
                                    || acc_lower.contains("auto mode")
                                    || acc_lower.contains("google ai")
                                {
                                    reader_ready.store(true, Ordering::Release);
                                }
                                if acc_lower.contains("for shortcuts") && acc_lower.contains("gemini ") {
                                    reader_shortcuts.store(true, Ordering::Release);
                                }
                                if lower.contains("started voice chat")
                                    || lower.contains("listening")
                                    || lower.contains("● live")
                                {
                                    reader_started.store(true, Ordering::Release);
                                }
                                if lower.contains("listening") {
                                    reader_listening.store(true, Ordering::Release);
                                }
                                let next = parse_antigravity_pty_status(
                                    &clean,
                                    reader_started.load(Ordering::Acquire),
                                );
                                if let Some((st, msg)) = next
                                    && last_state != format!("{st}:{msg}")
                                {
                                    last_state = format!("{st}:{msg}");
                                    emit_live(
                                        &reader_app,
                                        json!({
                                            "kind": "status",
                                            "engine": engine_name,
                                            "mode": st,
                                            "text": msg,
                                        }),
                                    );
                                }
                            }
                            PtyVoiceKind::Codex => {
                                let screen_text = vt.text();
                                let flags = super::native_dictate::inspect_screen(
                                    super::native_dictate::NativeDictateProvider::Codex,
                                    &screen_text,
                                    &vt_log,
                                );
                                if let Some(err) = super::native_dictate::diagnose_cli_error(
                                    super::native_dictate::NativeDictateProvider::Codex,
                                    &screen_text,
                                    &vt_log,
                                    None,
                                ) {
                                    *reader_fatal.lock().unwrap_or_else(|e| e.into_inner()) = Some(err);
                                }
                                if flags.prompt_ready || acc_lower.contains("ask codex") || acc_lower.contains("for shortcuts") {
                                    reader_ready.store(true, Ordering::Release);
                                }
                                if flags.recording
                                    || lower.contains("/voice stop")
                                    || lower.contains("voice conversation started")
                                    || lower.contains("use /voice mute")
                                    || (lower.contains("mic") && lower.contains("codex"))
                                {
                                    reader_started.store(true, Ordering::Release);
                                    reader_listening.store(true, Ordering::Release);
                                }
                                let next: Option<(&str, String)> = if flags.warming_up || lower.contains("connecting") {
                                    Some(("thinking", "Łączę z Codex…".into()))
                                } else if flags.recording
                                    || lower.contains("/voice stop")
                                    || lower.contains("voice conversation started")
                                    || lower.contains("use /voice mute")
                                    || (lower.contains("mic") && lower.contains("codex"))
                                {
                                    Some(("listening", "Słucham, mów teraz".into()))
                                } else {
                                    None
                                };
                                if let Some((st, msg)) = next
                                    && last_state != format!("{st}:{msg}")
                                {
                                    last_state = format!("{st}:{msg}");
                                    emit_live(
                                        &reader_app,
                                        json!({
                                            "kind": "status",
                                            "engine": engine_name,
                                            "mode": st,
                                            "text": msg,
                                        }),
                                    );
                                }
                            }
                            PtyVoiceKind::Claude => {
                                let screen_text = vt.text();
                                let flags = super::native_dictate::inspect_screen(
                                    super::native_dictate::NativeDictateProvider::Claude,
                                    &screen_text,
                                    &vt_log,
                                );
                                if let Some(err) = super::native_dictate::diagnose_cli_error(
                                    super::native_dictate::NativeDictateProvider::Claude,
                                    &screen_text,
                                    &vt_log,
                                    None,
                                ) {
                                    *reader_fatal.lock().unwrap_or_else(|e| e.into_inner()) = Some(err);
                                }
                                if let Some(reason) = claude_blocked_by_hook(&screen_text) {
                                    *reader_fatal.lock().unwrap_or_else(|e| e.into_inner()) = Some(refused_by_hook(&reason, &reader_cwd));
                                }
                                reader_claude_warming.store(flags.warming_up, Ordering::Release);
                                if flags.recording {
                                    reader_listening.store(true, Ordering::Release);
                                }
                                let screen_lower = screen_text.to_ascii_lowercase();
                                let is_busy = screen_lower.contains("esc to interrupt")
                                    || screen_lower.contains("thinking…")
                                    || screen_lower.contains("thinking...")
                                    || screen_lower.contains("working…")
                                    || screen_lower.contains("working...")
                                    || screen_text.lines().any(|l| {
                                        l.trim_start().strip_prefix(['●', '⏺', '✻', '✶', '✽', '✢', '·']).is_some_and(is_claude_progress)
                                    })
                                    || flags.processing;
                                if is_busy {
                                    reader_claude_busy.store(true, Ordering::Release);
                                    let msg = "Claude myśli…".to_string();
                                    if last_state != format!("thinking:{msg}") {
                                        last_state = format!("thinking:{msg}");
                                        emit_live(
                                            &reader_app,
                                            json!({
                                                "kind": "status",
                                                "engine": engine_name,
                                                "mode": "thinking",
                                                "text": msg,
                                            }),
                                        );
                                    }
                                } else if flags.prompt_ready {
                                    reader_claude_busy.store(false, Ordering::Release);
                                }
                                // Track Claude's latest concise prose reply above the composer box.
                                if let Some(reply) = extract_latest_claude_reply(&screen_text)
                                    && let Ok(mut st) = reader_claude_reply.lock()
                                    && st.0 != reply
                                {
                                    st.0 = reply;
                                    st.1 = Some(std::time::Instant::now());
                                }
                                // Capture live spoken transcript emitted by Claude's native /voice.
                                reader_claude_transcribing.store(screen_lower.contains("transcribing"), Ordering::Release);
                                let spoken = claude_composer_text(&screen_text);
                                if let Ok(mut st) = reader_claude_prompt.lock() {
                                    let text = spoken.clone().unwrap_or_default();
                                    if st.0 != text {
                                        st.1 = (!text.is_empty()).then(std::time::Instant::now);
                                        st.0 = text;
                                    }
                                }
                                if let Some(spoken) = spoken {
                                    let caption = format!("Ty: {spoken}");
                                    if last_state != format!("listening:{caption}") {
                                        last_state = format!("listening:{caption}");
                                        emit_live(
                                            &reader_app,
                                            json!({
                                                "kind": "status",
                                                "engine": engine_name,
                                                "mode": "listening",
                                                "text": caption,
                                            }),
                                        );
                                    }
                                }
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
        }).map_err(|e| e.to_string())?;

    if let Some(session) = claude {
        match claude_live::run(&app, &mut term, session, &cwd, &stop, &input_rx)? {
            Outcome::Done => return Ok(()),
            Outcome::Dictate => {
                if stop.load(Ordering::Acquire) {
                    return Ok(());
                }
                emit_live(&app, json!({
                    "kind": "status", "engine": "claude", "mode": "thinking",
                    "text": tr!("Brak połączeń głosowych. Włączam dyktowanie Claude…", "Voice calls unavailable. Starting Claude dictation…"),
                }));
                ready.store(true, Ordering::Release);
                voice_started.store(true, Ordering::Release);
                dictating.store(true, Ordering::Release);
            }
        }
    }
    let child = &mut term.child;

    // Wait for CLI authentication & TUI prompt before triggering built-in `/voice`.
    let wait_start = std::time::Instant::now();
    let mut shortcuts_since: Option<std::time::Instant> = None;
    while !stop.load(Ordering::Acquire)
        && !ready.load(Ordering::Acquire)
        && wait_start.elapsed() < Duration::from_secs(9)
    {
        if let Some(err) = fatal_error.lock().unwrap_or_else(|e| e.into_inner()).clone() {
            return Err(err.into());
        }
        if shortcuts_seen.load(Ordering::Acquire) {
            let since = *shortcuts_since.get_or_insert_with(std::time::Instant::now);
            if since.elapsed() >= Duration::from_millis(1800) {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(60));
    }
    if let Some(err) = fatal_error.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        return Err(err.into());
    }
    let mut claude_last_spoken_reply = claude_reply_state
        .lock()
        .map(|st| st.0.clone())
        .unwrap_or_default();
    let claude_voice_armed_at = std::time::Instant::now();
    if !stop.load(Ordering::Acquire) {
        std::thread::sleep(Duration::from_millis(320));
        if kind == PtyVoiceKind::Claude {
            if let Ok(mut w) = writer.lock() {
                let _ = w.write_all(b" ");
                let _ = w.flush();
            }
            emit_live(
                &app,
                json!({
                    "kind": "status",
                    "engine": engine_name,
                    "mode": "listening",
                    "text": tr!("Słucham, mów teraz", "Listening, speak now"),
                }),
            );
        } else {
            let start_cmd: &[u8] = match kind {
                PtyVoiceKind::Antigravity => b"/voice live",
                PtyVoiceKind::Codex => b"/voice",
                PtyVoiceKind::Claude => unreachable!(),
            };
            if let Ok(mut w) = writer.lock() {
                let _ = w.write_all(start_cmd);
                let _ = w.flush();
            }
            std::thread::sleep(Duration::from_millis(450));
            if let Ok(mut w) = writer.lock() {
                let _ = w.write_all(b"\r");
                let _ = w.flush();
            }
            // Wait for `listening` (up to 5s), retrying once if sign-in wasn't finished.
            let listen_wait = std::time::Instant::now();
            while !stop.load(Ordering::Acquire)
                && !voice_listening.load(Ordering::Acquire)
                && listen_wait.elapsed() < Duration::from_millis(5000)
            {
                if let Some(err) = fatal_error.lock().unwrap_or_else(|e| e.into_inner()).clone() {
                    return Err(err.into());
                }
                if !voice_started.load(Ordering::Acquire)
                    && listen_wait.elapsed() > Duration::from_millis(2200)
                    && listen_wait.elapsed() < Duration::from_millis(2350)
                {
                    if let Ok(mut w) = writer.lock() {
                        let _ = w.write_all(b"\x15");
                        let _ = w.write_all(start_cmd);
                        let _ = w.flush();
                    }
                    std::thread::sleep(Duration::from_millis(450));
                    if let Ok(mut w) = writer.lock() {
                        let _ = w.write_all(b"\r");
                        let _ = w.flush();
                    }
                }
                std::thread::sleep(Duration::from_millis(80));
            }
        }
    }

    let meter = VoiceMeter::start(&app, kind == PtyVoiceKind::Codex);
    let mut muted = false;
    meter.listen(true);
    let mut claude_muted = false;
    let mut claude_submitting_until: Option<std::time::Instant> = None;
    let mut claude_turn_pending = false;
    let mut claude_released_at: Option<std::time::Instant> = None;
    let mut claude_sent_at: Option<std::time::Instant> = None;
    let mut claude_was_speaking = false;
    let mut claude_resume_mic_at: Option<std::time::Instant> = None;
    let mut claude_slash_fallback_sent = false;
    let poll_interval = if kind == PtyVoiceKind::Claude {
        super::native_dictate::CLAUDE_HOLD_PULSE
    } else {
        Duration::from_millis(120)
    };

    while !stop.load(Ordering::Acquire) {
        if let Some(err) = fatal_error.lock().unwrap_or_else(|e| e.into_inner()).clone() {
            return Err(err.into());
        }
        if let Ok(Some(status)) = child.try_wait() {
            let err = fatal_error
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
                .unwrap_or_else(|| {
                    if status.success() {
                        "Proces głosowy zakończył pracę.".into()
                    } else {
                        format!("Proces głosowy przerwał pracę (kod {}).", status.exit_code())
                    }
                });
            return Err(err.into());
        }
        if kind == PtyVoiceKind::Claude {
            let now = std::time::Instant::now();
            let tts_speaking = app
                .try_state::<super::tts::Tts>()
                .is_some_and(|tts| tts.is_speaking());
            if tts_speaking {
                claude_was_speaking = true;
            } else if claude_was_speaking {
                claude_was_speaking = false;
                claude_resume_mic_at = Some(now + Duration::from_millis(450));
                if !claude_muted {
                    emit_live(
                        &app,
                        json!({
                            "kind": "status",
                            "engine": engine_name,
                            "mode": "listening",
                            "text": "Słucham, mów teraz",
                        }),
                    );
                }
            }
            // When Claude finishes a turn, display and speak its concise reply (while pausing mic pulses).
            if claude_turn_pending && !claude_busy.load(Ordering::Acquire) && !tts_speaking {
                let ready_reply = claude_reply_state.lock().ok().and_then(|st| {
                    let changed_at = st.1?;
                    if !st.0.is_empty()
                        && st.0 != claude_last_spoken_reply
                        && changed_at.elapsed() >= Duration::from_millis(350)
                    {
                        Some(st.0.clone())
                    } else {
                        None
                    }
                });
                if let Some(reply) = ready_reply {
                    claude_last_spoken_reply = reply.clone();
                    claude_turn_pending = false;
                    claude_submitting_until = None;
                    emit_live(
                        &app,
                        json!({
                            "kind": "status",
                            "engine": engine_name,
                            "mode": "speaking",
                            "text": format!("Claude: {reply}"),
                        }),
                    );
                    if let Some(tts) = app.try_state::<super::tts::Tts>() {
                        match tts.speak_with_preference(&app, reply, true) {
                            Ok(()) => {
                                claude_was_speaking = true;
                            }
                            Err(err) => {
                                emit_live(
                                    &app,
                                    json!({
                                        "kind": "status",
                                        "engine": engine_name,
                                        "mode": "muted",
                                        "text": format!("Nie udało się przeczytać odpowiedzi: {err}"),
                                    }),
                                );
                            }
                        }
                    }
                }
            }
            let waiting_submit = claude_submitting_until.is_some_and(|until| now < until);
            let waiting_echo = claude_resume_mic_at.is_some_and(|until| now < until);
            let listening_again = |app: &AppHandle| {
                emit_live(
                    app,
                    json!({
                        "kind": "status",
                        "engine": engine_name,
                        "mode": "listening",
                        "text": "Słucham, mów teraz",
                    }),
                );
            };
            // The answer never came (or was not recognized on the screen): do not keep the status hanging.
            if claude_turn_pending
                && !claude_busy.load(Ordering::Acquire)
                && claude_sent_at.is_some_and(|at| at.elapsed() >= Duration::from_secs(20))
            {
                claude_turn_pending = false;
                claude_sent_at = None;
                if !claude_muted {
                    listening_again(&app);
                }
            }
            if let Some(released_at) = claude_released_at {
                let has_text = claude_prompt_state.lock().is_ok_and(|st| !st.0.is_empty());
                match claude_submit_step(released_at.elapsed(), claude_transcribing.load(Ordering::Acquire), has_text) {
                    SubmitStep::Wait => {}
                    SubmitStep::Send => {
                        claude_released_at = None;
                        if let Ok(mut w) = writer.lock() {
                            let _ = w.write_all(b"\r");
                            let _ = w.flush();
                        }
                        claude_turn_pending = true;
                        claude_sent_at = Some(now);
                        claude_submitting_until = Some(now + Duration::from_millis(2200));
                        emit_live(
                            &app,
                            json!({
                                "kind": "status",
                                "engine": engine_name,
                                "mode": "thinking",
                                "text": "Claude odpowiada…",
                            }),
                        );
                    }
                    SubmitStep::Listen => {
                        claude_released_at = None;
                        listening_again(&app);
                    }
                }
            } else if !claude_muted
                && !claude_busy.load(Ordering::Acquire)
                && !waiting_submit
                && !waiting_echo
                && !tts_speaking
            {
                let paused = claude_prompt_state.lock().is_ok_and(|st| {
                    st.0.chars().count() >= 2
                        && st.1.is_some_and(|changed_at| changed_at.elapsed() >= Duration::from_millis(1450))
                });
                if paused {
                    // No more Space from now on: Claude Code ends the recording, then Desk sends the text.
                    claude_released_at = Some(now);
                } else if !claude_slash_fallback_sent
                    && !voice_listening.load(Ordering::Acquire)
                    && !claude_warming.load(Ordering::Acquire)
                    && claude_voice_armed_at.elapsed() >= Duration::from_millis(1200)
                {
                    claude_slash_fallback_sent = true;
                    if let Ok(mut w) = writer.lock() {
                        let _ = w.write_all(b"\x15/voice hold");
                        let _ = w.flush();
                    }
                    std::thread::sleep(Duration::from_millis(220));
                    if let Ok(mut w) = writer.lock() {
                        let _ = w.write_all(b"\r");
                        let _ = w.flush();
                    }
                    std::thread::sleep(Duration::from_millis(280));
                    if let Ok(mut w) = writer.lock() {
                        let _ = w.write_all(b"\x15");
                        let _ = w.flush();
                    }
                } else if let Ok(mut w) = writer.lock() {
                    // Keep Claude 2.1.x hold-to-talk Space cadence alive (~40ms) so native Anthropic STT stays open.
                    let _ = w.write_all(b" ");
                    let _ = w.flush();
                }
            }
        }
        match input_rx.recv_timeout(poll_interval) {
            Ok(msg) => {
                if let Ok(mut w) = writer.lock() {
                    if msg == "__MUTE__" {
                        muted = !muted;
                        meter.listen(!muted);
                        match kind {
                            PtyVoiceKind::Antigravity => {
                                let _ = w.write_all(b"\x1b[17~"); // F6 mute toggle
                            }
                            PtyVoiceKind::Codex => {
                                let _ = w.write_all(b"/voice mute\r");
                            }
                            PtyVoiceKind::Claude => {
                                claude_muted = !claude_muted;
                                emit_live(
                                    &app,
                                    json!({
                                        "kind": "status",
                                        "engine": engine_name,
                                        "mode": if claude_muted { "muted" } else { "listening" },
                                        "text": if claude_muted {
                                            "Mikrofon wyciszony"
                                        } else {
                                            "Słucham, mów teraz"
                                        },
                                    }),
                                );
                            }
                        }
                    } else if !msg.trim().is_empty() {
                        if kind == PtyVoiceKind::Claude {
                            claude_turn_pending = true;
                            claude_submitting_until = Some(std::time::Instant::now() + Duration::from_millis(1800));
                            let _ = w.write_all(b"\x15");
                        }
                        let _ = w.write_all(msg.trim().as_bytes());
                        let _ = w.write_all(b"\r");
                    }
                    let _ = w.flush();
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    drop(meter);
    // Hang up cleanly before killing the background PTY process.
    if let Ok(mut w) = writer.lock() {
        match kind {
            PtyVoiceKind::Antigravity => {
                let _ = w.write_all(b"\x1b"); // Esc hangs up live voice on empty prompt
                let _ = w.flush();
                std::thread::sleep(Duration::from_millis(120));
                let _ = w.write_all(b"/voice stop\r");
            }
            PtyVoiceKind::Codex => {
                let _ = w.write_all(b"/voice stop\r");
            }
            PtyVoiceKind::Claude => {
                let _ = w.write_all(b"\x15\x1b\x03");
            }
        }
        let _ = w.flush();
    }
    std::thread::sleep(Duration::from_millis(250));
    drop(writer);
    Ok(())
}

fn start_pty_voice(
    app: &AppHandle,
    live: &LiveHub,
    kind: PtyVoiceKind,
    bin: PathBuf,
    cwd: Option<PathBuf>,
    model: Option<String>,
    wants: super::live_start::Wants,
) -> Result<EngineStatus, String> {
    // Stop any local Desk mic capture or native dictation so CoreAudio is cleanly free.
    super::native_dictate::cancel(app);
    super::stop(app, false);
    if let Some(prev_done) = live.done.lock().unwrap().take() {
        let wait_prev = std::time::Instant::now();
        while !prev_done.load(Ordering::Acquire) && wait_prev.elapsed() < Duration::from_millis(700) {
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    let my_gen = live.session_gen.fetch_add(1, Ordering::AcqRel) + 1;
    let stop = Arc::new(AtomicBool::new(false));
    let done = Arc::new(AtomicBool::new(false));
    let (tx, rx) = mpsc::channel::<String>();
    *live.stop.lock().unwrap() = Some(stop.clone());
    *live.done.lock().unwrap() = Some(done.clone());
    *live.pty_tx.lock().unwrap() = Some(tx);
    live.running.store(true, Ordering::Release);
    *live.conversation.lock().unwrap() = LiveConversation::start(kind.engine_id());
    live.claude_history.lock().unwrap().clear();
    let engine = kind.engine_str();
    let initial_text = match kind {
        PtyVoiceKind::Antigravity => "Łączę z Antigravity…",
        PtyVoiceKind::Codex => "Łączę z Codex…",
        PtyVoiceKind::Claude => tr!("Uruchamiam Claude…", "Starting Claude…"),
    };
    emit_live(
        app,
        json!({
            "kind": "start",
            "engine": engine,
            "choice": engine,
            "mode": "thinking",
            "text": initial_text,
        }),
    );
    let handle = app.clone();
    std::thread::Builder::new()
        .name(format!("voice-live-pty-{engine}"))
        .spawn(move || {
            let res = run_pty_voice(handle.clone(), kind, bin, cwd, model, wants, stop.clone(), rx);
            done.store(true, Ordering::Release);
            let is_current = handle
                .try_state::<LiveHub>()
                .map(|hub| {
                    if hub.session_gen.load(Ordering::Acquire) == my_gen {
                        hub.running.store(false, Ordering::Release);
                        *hub.pty_tx.lock().unwrap_or_else(|e| e.into_inner()) = None;
                        true
                    } else {
                        false
                    }
                })
                .unwrap_or(false);
            if is_current && !stop.load(Ordering::Acquire) {
                if let Err(failure) = res {
                    let (err, setup) = match failure {
                        Failed::Setup(what) => (what, true),
                        Failed::Lost(why) => (why, false),
                    };
                    emit_live(
                        &handle,
                        json!({
                            "kind": "fallback",
                            "engine": engine,
                            "text": err,
                            "dropped": false,
                            "setup": setup,
                        }),
                    );
                } else {
                    emit_live(&handle, json!({ "kind": "stop" }));
                }
            }
        })
        .map_err(|e| e.to_string())?;
    let mut st = current_status(app);
    st.active = kind.engine_id();
    Ok(st)
}

pub(super) fn emit_live(app: &AppHandle, payload: Value) {
    crate::remarks::follow(app, &payload);
    crate::freefall::emit_ui(app, "voice://live", payload);
}

fn current_status(app: &AppHandle) -> EngineStatus {
    let hub = app.state::<EngineHub>();
    let choice = *hub.choice.lock().unwrap();
    let cost = hub.cost.lock().unwrap().clone();
    let local_ready = super::stt::Stt::has_local_model(app);
    status(
        choice,
        hub.keys.as_ref(),
        &cost,
        computer_control_present(),
        network_online(),
        local_ready,
    )
}

pub(crate) fn cli_install_message(provider: &str) -> String {
    match provider {
        "codex" | "codex-fast" | "openai" => if cfg!(target_os = "macos") {
            tr!(
                "Wymagana aplikacja/CLI: Codex (OpenAI). Zainstaluj przez: npm install -g @openai/codex (lub brew install --cask codex), zaloguj się przez `codex login` i spróbuj ponownie.",
                "Required CLI/app: Codex (OpenAI). Install via `npm install -g @openai/codex` (or `brew install --cask codex`), sign in with `codex login`, and try again."
            )
            .into()
        } else {
            tr!(
                "Wymagana aplikacja/CLI: Codex (OpenAI). Zainstaluj przez: npm install -g @openai/codex, zaloguj się przez `codex login` i spróbuj ponownie.",
                "Required CLI/app: Codex (OpenAI). Install via `npm install -g @openai/codex`, sign in with `codex login`, and try again."
            )
            .into()
        },
        "claude" => if cfg!(target_os = "macos") {
            tr!(
                "Wymagana aplikacja/CLI: Claude Code. Zainstaluj przez: brew install --cask claude-code (lub https://claude.ai/download), zaloguj się przez `claude` i spróbuj ponownie.",
                "Required CLI/app: Claude Code. Install via `brew install --cask claude-code` (or https://claude.ai/download), sign in with `claude`, and try again."
            )
            .into()
        } else {
            tr!(
                "Wymagana aplikacja/CLI: Claude Code. Zainstaluj przez: npm install -g @anthropic-ai/claude-code (lub https://claude.ai/download), zaloguj się przez `claude` i spróbuj ponownie.",
                "Required CLI/app: Claude Code. Install via `npm install -g @anthropic-ai/claude-code` (or https://claude.ai/download), sign in with `claude`, and try again."
            )
            .into()
        },
        "gemini" => tr!(
            "Wymagana aplikacja/CLI: Gemini CLI. Zainstaluj przez: npm install -g @google/gemini-cli, zaloguj się przez `gemini` i spróbuj ponownie.",
            "Required CLI/app: Gemini CLI. Install via `npm install -g @google/gemini-cli`, sign in with `gemini`, and try again."
        )
        .into(),
        other => format!("Nieznany dostawca głosu na żywo: {other}"),
    }
}

fn check_cli_installed(provider: &str) -> Result<PathBuf, String> {
    match provider {
        "codex" | "codex-fast" | "openai" => crate::agents::which("codex"),
        "claude" => crate::agents::which("claude"),
        "gemini" => crate::agents::which("agy").or_else(|| crate::agents::which("gemini")),
        _ => None,
    }
    .ok_or_else(|| cli_install_message(provider))
}

fn classify_http(status: u16) -> FailReason {
    match status {
        401 | 403 => FailReason::Auth,
        429 => FailReason::Limit,
        _ => FailReason::Provider,
    }
}

fn add_openai_usage(cost: &mut CostCounter, event: &Value) {
    let usage = event.pointer("/response/usage").or_else(|| event.get("usage"));
    let Some(usage) = usage else { return };
    let audio_in = usage
        .pointer("/input_token_details/audio_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let text_in = usage
        .pointer("/input_token_details/text_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let audio_out = usage
        .pointer("/output_token_details/audio_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let text_out = usage
        .pointer("/output_token_details/text_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if audio_in + audio_out + text_in + text_out > 0 {
        cost.add_openai_realtime(audio_in, audio_out, text_in, text_out);
    }
}

fn add_gemini_usage(cost: &mut CostCounter, event: &Value) {
    let usage = event.get("usageMetadata").or_else(|| event.pointer("/serverContent/usageMetadata"));
    let Some(usage) = usage else { return };
    let prompt = usage.get("promptTokenCount").and_then(Value::as_u64).unwrap_or(0);
    let out = usage
        .get("candidatesTokenCount")
        .or_else(|| usage.get("responseTokenCount"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    if prompt + out > 0 {
        cost.add_gemini_live(prompt, out, 0, 0);
    }
}

fn add_claude_usage(cost: &mut CostCounter, response: &Value) {
    let inn = response.pointer("/usage/input_tokens").and_then(Value::as_u64).unwrap_or(0);
    let out = response.pointer("/usage/output_tokens").and_then(Value::as_u64).unwrap_or(0);
    if inn + out > 0 {
        cost.add_claude_cascade(inn, out);
    }
}

fn claude_text(response: &Value) -> String {
    response
        .get("content")
        .and_then(Value::as_array)
        .map(|blocks| {
            blocks
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default()
}

fn claude_tools_payload(tools: &[super::engine::ToolSpec]) -> Vec<Value> {
    tools
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.description,
                "input_schema": t.parameters,
            })
        })
        .collect()
}

pub fn run_claude_turn(
    key: &str,
    history: &mut Vec<Value>,
    user_text: &str,
    tools: &dyn VoiceTools,
    cost: &mut CostCounter,
) -> Result<String, FailReason> {
    history.push(json!({ "role": "user", "content": user_text }));
    for _ in 0..8 {
        let body = json!({
            "model": CLAUDE_MODEL,
            "max_tokens": 1024,
            "system": format!("{} {}", "You are Desk, a voice assistant. Speak briefly. Use Desk tools to inspect projects and sessions, and computer_control when it is listed. Never invent tool results.", crate::spoken_now::line()),
            "tools": claude_tools_payload(&tools.list()),
            "messages": history,
        });
        let response = ureq::post(CLAUDE_URL)
            .set("x-api-key", key)
            .set("anthropic-version", CLAUDE_VERSION)
            .set("content-type", "application/json")
            .send_string(&body.to_string())
            .map_err(|e| match e {
                ureq::Error::Status(code, _) => classify_http(code),
                ureq::Error::Transport(_) => FailReason::Offline,
            })?;
        let raw = response.into_string().map_err(|_| FailReason::Provider)?;
        let value: Value = serde_json::from_str(&raw).map_err(|_| FailReason::Provider)?;
        add_claude_usage(cost, &value);
        let calls = parse_claude_tool_uses(&value);
        history.push(json!({ "role": "assistant", "content": value.get("content").cloned().unwrap_or(json!([])) }));
        if calls.is_empty() {
            return Ok(claude_text(&value));
        }
        let mut results = Vec::new();
        for call in calls {
            let output = round_trip(tools, &call).unwrap_or_else(|e| json!({ "error": e }));
            results.push(claude_tool_result(&call.id, &output));
        }
        history.push(json!({ "role": "user", "content": results }));
    }
    Err(FailReason::Provider)
}

fn start_mic(running: Arc<AtomicBool>, target_rate: u32, tx: mpsc::SyncSender<Vec<u8>>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // Reuse the same permission prompt path as local capture by opening the device.
    }
    let device = cpal::default_host()
        .default_input_device()
        .ok_or("Nie znaleziono mikrofonu")?;
    let format = device
        .default_input_config()
        .map_err(|e| format!("Brak konfiguracji mikrofonu: {e}"))?;
    let config = format.config();
    let rate = config.sample_rate;
    let channels = config.channels as usize;
    let (block_tx, block_rx) = mpsc::sync_channel::<Vec<f32>>(12);
    let stream = match format.sample_format() {
        SampleFormat::F32 => input_stream::<f32>(&device, &config, channels, block_tx),
        SampleFormat::I16 => input_stream::<i16>(&device, &config, channels, block_tx),
        SampleFormat::I32 => input_stream::<i32>(&device, &config, channels, block_tx),
        SampleFormat::U16 => input_stream::<u16>(&device, &config, channels, block_tx),
        f => Err(format!("Nieobsługiwany format mikrofonu: {f}")),
    }?;
    stream.play().map_err(|e| e.to_string())?;
    std::thread::Builder::new()
        .name("voice-live-mic".into())
        .spawn(move || {
            let _stream = stream;
            while running.load(Ordering::Acquire) {
                match block_rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(block) => {
                        let resampled = resample(&block, rate, target_rate);
                        let pcm = f32_to_pcm16_le(&resampled);
                        if tx.try_send(pcm).is_err() {
                            break;
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(_) => break,
                }
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn input_stream<T: SizedSample>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    channels: usize,
    tx: mpsc::SyncSender<Vec<f32>>,
) -> Result<cpal::Stream, String>
where
    f32: FromSample<T>,
{
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                let mut mono = Vec::with_capacity(data.len() / channels.max(1));
                for frame in data.chunks_exact(channels.max(1)) {
                    let sample = frame.iter().map(|s| s.to_sample::<f32>()).sum::<f32>() / channels.max(1) as f32;
                    mono.push(sample);
                }
                let _ = tx.try_send(mono);
            },
            |_| {},
            None,
        )
        .map_err(|e| e.to_string())
}

async fn connect_ws(
    url: &str,
    headers: &[(&str, &str)],
) -> Result<
    tokio_websockets::WebSocketStream<tokio_websockets::MaybeTlsStream<tokio::net::TcpStream>>,
    String,
> {
    let mut builder = ClientBuilder::new().uri(url).map_err(|e| e.to_string())?;
    for (name, value) in headers {
        builder = builder
            .add_header(
                name.parse().map_err(|e: http::header::InvalidHeaderName| e.to_string())?,
                value.parse().map_err(|e: http::header::InvalidHeaderValue| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
    }
    let (socket, _) = builder.connect().await.map_err(|e| e.to_string())?;
    Ok(socket)
}

fn should_clear_openai_playback(event: &Value) -> bool {
    matches!(
        event.get("type").and_then(Value::as_str),
        Some("input_audio_buffer.speech_started" | "response.cancelled")
    )
}

fn should_clear_gemini_playback(event: &Value) -> bool {
    event
        .pointer("/serverContent/interrupted")
        .and_then(Value::as_bool)
        == Some(true)
}

async fn run_openai(
    app: AppHandle,
    key: String,
    stop: Arc<AtomicBool>,
    tools: Arc<DeskVoiceTools>,
) -> Result<(), FailReason> {
    let listed = tools.list();
    let mut socket = connect_ws(
        OPENAI_URL,
        &[("Authorization", &format!("Bearer {key}"))],
    )
    .await
    .map_err(|_| FailReason::Offline)?;
    socket
        .send(Message::text(openai_session_update(&listed).to_string()))
        .await
        .map_err(|_| FailReason::Offline)?;

    let playback = Playback::start(&app, OutputSource::Live, stop.clone()).ok();
    let (pcm_tx, pcm_rx) = mpsc::sync_channel::<Vec<u8>>(24);
    start_mic(stop.clone(), 24_000, pcm_tx).map_err(|_| FailReason::Provider)?;
    let mut handled_calls = std::collections::HashSet::<String>::new();

    while !stop.load(Ordering::Acquire) {
        while let Ok(pcm) = pcm_rx.try_recv() {
            let event = json!({
                "type": "input_audio_buffer.append",
                "audio": base64::engine::general_purpose::STANDARD.encode(pcm),
            });
            if socket.send(Message::text(event.to_string())).await.is_err() {
                return Err(FailReason::Offline);
            }
        }
        let next = tokio::time::timeout(Duration::from_millis(20), socket.next()).await;
        let Ok(Some(msg)) = next else { continue };
        let Ok(msg) = msg else { return Err(FailReason::Offline) };
        let Some(text) = msg.as_text() else { continue };
        let Ok(event) = serde_json::from_str::<Value>(text) else { continue };
        let kind = event.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "error" {
            let code = event.pointer("/error/code").and_then(Value::as_str).unwrap_or("");
            if code.contains("rate") || code.contains("limit") {
                return Err(FailReason::Limit);
            }
            if code.contains("auth") || code.contains("invalid_api_key") {
                return Err(FailReason::Auth);
            }
            return Err(FailReason::Provider);
        }
        if should_clear_openai_playback(&event)
            && let Some(player) = playback.as_ref()
        {
            player.clear();
        }
        if kind == "response.output_audio.delta" || kind == "response.audio.delta" {
            if let (Some(player), Some(delta)) = (playback.as_ref(), event.get("delta").and_then(Value::as_str))
                && let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(delta)
            {
                player.push_pcm16_le(&bytes, 24_000);
            }
        }
        if kind == "response.output_audio_transcript.delta" || kind == "response.audio_transcript.delta" {
            if let Some(delta) = event.get("delta").and_then(Value::as_str) {
                emit_live(&app, json!({ "kind": "reply", "text": delta, "engine": "openai" }));
            }
        }
        if let Some(call) = parse_openai_tool_call(&event)
            && handled_calls.insert(call.id.clone())
        {
            let output = round_trip(tools.as_ref(), &call).unwrap_or_else(|e| json!({ "error": e }));
            let _ = socket
                .send(Message::text(openai_tool_result_event(&call.id, &output).to_string()))
                .await;
            let _ = socket
                .send(Message::text(json!({"type":"response.create"}).to_string()))
                .await;
        }
        if kind == "response.done" {
            let hub = app.state::<EngineHub>();
            add_openai_usage(&mut hub.cost.lock().unwrap(), &event);
        }
    }
    Ok(())
}

async fn run_gemini(
    app: AppHandle,
    key: String,
    stop: Arc<AtomicBool>,
    tools: Arc<DeskVoiceTools>,
) -> Result<(), FailReason> {
    let listed = tools.list();
    let mut socket = connect_ws(GEMINI_URL, &[("x-goog-api-key", &key)])
        .await
        .map_err(|_| FailReason::Offline)?;
    socket
        .send(Message::text(gemini_setup(&listed).to_string()))
        .await
        .map_err(|_| FailReason::Offline)?;

    let setup_deadline = std::time::Instant::now() + Duration::from_secs(8);
    loop {
        if std::time::Instant::now() > setup_deadline {
            return Err(FailReason::Provider);
        }
        let Some(msg) = socket.next().await else {
            return Err(FailReason::Offline);
        };
        let Ok(msg) = msg else { return Err(FailReason::Offline) };
        let Some(text) = msg.as_text() else { continue };
        let Ok(event) = serde_json::from_str::<Value>(text) else { continue };
        if event.get("setupComplete").is_some() {
            break;
        }
        if event.get("error").is_some() {
            return Err(FailReason::Provider);
        }
    }

    let playback = Playback::start(&app, OutputSource::Live, stop.clone()).ok();
    let (pcm_tx, pcm_rx) = mpsc::sync_channel::<Vec<u8>>(24);
    start_mic(stop.clone(), 16_000, pcm_tx).map_err(|_| FailReason::Provider)?;
    let mut last_keepalive = std::time::Instant::now();

    while !stop.load(Ordering::Acquire) {
        let mut sent = false;
        while let Ok(pcm) = pcm_rx.try_recv() {
            let event = json!({
                "realtimeInput": {
                    "audio": {
                        "mimeType": "audio/pcm;rate=16000",
                        "data": base64::engine::general_purpose::STANDARD.encode(pcm),
                    }
                }
            });
            if socket.send(Message::text(event.to_string())).await.is_err() {
                return Err(FailReason::Offline);
            }
            sent = true;
        }
        if !sent && last_keepalive.elapsed() > Duration::from_secs(20) {
            // Live sockets close after 120 s of client silence; a tiny silent frame keeps the turn open.
            let silence = vec![0u8; 320];
            let event = json!({
                "realtimeInput": {
                    "audio": {
                        "mimeType": "audio/pcm;rate=16000",
                        "data": base64::engine::general_purpose::STANDARD.encode(silence),
                    }
                }
            });
            let _ = socket.send(Message::text(event.to_string())).await;
            last_keepalive = std::time::Instant::now();
        } else if sent {
            last_keepalive = std::time::Instant::now();
        }

        let next = tokio::time::timeout(Duration::from_millis(20), socket.next()).await;
        let Ok(Some(msg)) = next else { continue };
        let Ok(msg) = msg else { return Err(FailReason::Offline) };
        let Some(text) = msg.as_text() else { continue };
        let Ok(event) = serde_json::from_str::<Value>(text) else { continue };
        if event.get("goAway").is_some() {
            return Err(FailReason::Limit);
        }
        {
            let hub = app.state::<EngineHub>();
            add_gemini_usage(&mut hub.cost.lock().unwrap(), &event);
        }
        let calls = parse_gemini_tool_calls(&event);
        if !calls.is_empty() {
            let mut results = Vec::new();
            for call in calls {
                let output = round_trip(tools.as_ref(), &call).unwrap_or_else(|e| json!({ "error": e }));
                results.push((call, output));
            }
            let _ = socket
                .send(Message::text(gemini_tool_response(&results).to_string()))
                .await;
        }
        if should_clear_gemini_playback(&event)
            && let Some(player) = playback.as_ref()
        {
            player.clear();
        }
        if let Some(parts) = event.pointer("/serverContent/modelTurn/parts").and_then(Value::as_array) {
            for part in parts {
                if let Some(data) = part.pointer("/inlineData/data").and_then(Value::as_str)
                    && let (Some(player), Ok(bytes)) = (
                        playback.as_ref(),
                        base64::engine::general_purpose::STANDARD.decode(data),
                    )
                {
                    player.push_pcm16_le(&bytes, 24_000);
                }
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    emit_live(&app, json!({ "kind": "reply", "text": text, "engine": "gemini" }));
                }
            }
        }
        if let Some(text) = event
            .pointer("/serverContent/outputTranscription/text")
            .and_then(Value::as_str)
        {
            emit_live(&app, json!({ "kind": "reply", "text": text, "engine": "gemini" }));
        }
    }
    Ok(())
}

fn fail_over_local(app: &AppHandle, reason: FailReason) {
    let hub = app.state::<EngineHub>();
    let live = app.state::<LiveHub>();
    let avail = availability_from_keys(
        hub.keys.as_ref(),
        network_online(),
        true,
        computer_control_present(),
    );
    let mut conv = live.conversation.lock().unwrap();
    let next = fallback_after_failure(conv.engine, reason, &avail);
    conv.fail_over(reason, &avail);
    emit_live(
        app,
        json!({
            "kind": "fallback",
            "engine": next.as_str(),
            "dropped": conv.dropped,
            "history": conv.history,
        }),
    );
}

fn spawn_paid(app: AppHandle, engine: EngineId, key: String, stop: Arc<AtomicBool>) {
    std::thread::Builder::new()
        .name("voice-live".into())
        .spawn(move || {
            let tools = Arc::new(DeskVoiceTools::new(app.clone()));
            let result = tauri::async_runtime::block_on(async {
                match engine {
                    EngineId::Openai => run_openai(app.clone(), key, stop.clone(), tools).await,
                    EngineId::Gemini => run_gemini(app.clone(), key, stop.clone(), tools).await,
                    _ => Ok(()),
                }
            });
            if let Err(reason) = result
                && !stop.load(Ordering::Acquire)
            {
                fail_over_local(&app, reason);
            }
            if let Some(live) = app.try_state::<LiveHub>() {
                live.running.store(false, Ordering::Release);
            }
        })
        .ok();
}

#[tauri::command]
pub fn voice_engine_status(app: AppHandle) -> EngineStatus {
    current_status(&app)
}

#[tauri::command]
pub fn voice_engine_set(app: AppHandle, choice: String) -> Result<EngineStatus, String> {
    let parsed = EngineChoice::parse(&choice).ok_or_else(|| "unknown engine choice".to_string())?;
    let hub = app.state::<EngineHub>();
    *hub.choice.lock().unwrap() = parsed;
    save_choice(&hub.support, parsed)?;
    Ok(current_status(&app))
}

#[tauri::command]
pub fn voice_engine_set_key(app: AppHandle, provider: String, key: String) -> Result<EngineStatus, String> {
    let hub = app.state::<EngineHub>();
    hub.keys.set(&provider, &key)?;
    Ok(current_status(&app))
}

#[tauri::command]
pub fn voice_engine_clear_key(app: AppHandle, provider: String) -> Result<EngineStatus, String> {
    let hub = app.state::<EngineHub>();
    hub.keys.delete(&provider)?;
    Ok(current_status(&app))
}

#[tauri::command]
pub fn voice_live_start(
    app: AppHandle,
    provider: Option<String>,
    cwd: Option<String>,
    model: Option<String>,
    screen: Option<bool>,
    // The chat that takes the remarks: the one whose button started the conversation.
    chat: Option<String>,
) -> Result<EngineStatus, String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err("Desk jest zablokowany".into());
    }
    let wants = super::live_start::Wants { screen: screen.unwrap_or(true), notes_for: chat.filter(|chat| !chat.is_empty()) };
    let live = app.state::<LiveHub>();
    live.session_gen.fetch_add(1, Ordering::AcqRel);
    if let Some(prev) = live.stop.lock().unwrap().take() {
        prev.store(true, Ordering::Release);
    }
    *live.pty_tx.lock().unwrap() = None;
    let cwd_path = cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    if let Some(raw_provider) = provider.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let norm = raw_provider.to_ascii_lowercase();
        match norm.as_str() {
            "codex" | "openai" => {
                let codex_bin = check_cli_installed("codex")?;
                // Launch Codex's own native `/voice` session in a background PTY (zero API key!).
                return start_pty_voice(&app, &live, PtyVoiceKind::Codex, codex_bin, cwd_path, None, wants);
            }
            "codex-fast" => {
                let _ = check_cli_installed("codex")?;
                let mut st = current_status(&app);
                st.active = EngineId::Local;
                return Ok(st);
            }
            "claude" => {
                let claude_bin = check_cli_installed("claude")?;
                // Launch Claude Code's own native `/voice` in a background PTY (zero Whisper, zero API key!).
                return start_pty_voice(&app, &live, PtyVoiceKind::Claude, claude_bin, cwd_path, model, wants);
            }
            "gemini" => {
                // Launch Antigravity (`agy`) native `/voice live` (real Google Gemini Live voice, zero Whisper/API!).
                if let Some(agy_bin) = crate::agents::which("agy") {
                    return start_pty_voice(&app, &live, PtyVoiceKind::Antigravity, agy_bin, cwd_path, None, wants);
                }
                return Err("Wymagane Antigravity CLI (`agy`) do natywnej rozmowy Gemini Live (bez Whispera).".into());
            }
            "local" => {
                let mut st = current_status(&app);
                st.active = EngineId::Local;
                return Ok(st);
            }
            _ => return Err(cli_install_message(raw_provider)),
        }
    }

    let st = current_status(&app);
    live.running.store(true, Ordering::Release);
    *live.conversation.lock().unwrap() = LiveConversation::start(st.active);
    live.claude_history.lock().unwrap().clear();
    emit_live(
        &app,
        json!({ "kind": "start", "engine": st.active.as_str(), "choice": st.choice.as_str() }),
    );
    if st.active == EngineId::Local {
        return Ok(st);
    }
    let account = st.active.as_str();
    let key = app
        .state::<EngineHub>()
        .keys
        .get(account)
        .ok_or_else(|| "missing voice API key".to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    *live.stop.lock().unwrap() = Some(stop.clone());
    if st.active == EngineId::Claude {
        return Ok(st);
    }
    spawn_paid(app.clone(), st.active, key, stop);
    Ok(st)
}

#[tauri::command]
pub fn voice_live_stop(app: AppHandle) {
    let live = app.state::<LiveHub>();
    live.session_gen.fetch_add(1, Ordering::AcqRel);
    live.running.store(false, Ordering::Release);
    *live.pty_tx.lock().unwrap() = None;
    if let Some(stop) = live.stop.lock().unwrap().take() {
        stop.store(true, Ordering::Release);
    }
    if let Some(tts) = app.try_state::<super::tts::Tts>() {
        tts.stop();
    }
    emit_live(&app, json!({ "kind": "stop" }));
}

#[tauri::command]
pub fn voice_live_text(app: AppHandle, text: String) -> Result<String, String> {
    let live = app.state::<LiveHub>();
    if !live.running.load(Ordering::Acquire) {
        return Err("live conversation is not running".into());
    }
    if text != "__MUTE__" {
        super::heard::note(&text);
    }
    if let Some(tx) = live.pty_tx.lock().unwrap().as_ref() {
        tx.send(text)
            .map_err(|_| "Proces głosowy w tle został zakończony.".to_string())?;
        return Ok(String::new());
    }
    let engine = live.conversation.lock().unwrap().engine;
    live.conversation.lock().unwrap().say(&text);
    if engine != EngineId::Claude {
        return Ok(String::new());
    }
    let key = app
        .state::<EngineHub>()
        .keys
        .get("claude")
        .ok_or_else(|| "missing voice API key".to_string())?;
    let tools = DeskVoiceTools::new(app.clone());
    let mut history = live.claude_history.lock().unwrap().clone();
    let mut cost = CostCounter::default();
    match run_claude_turn(&key, &mut history, &text, &tools, &mut cost) {
        Ok(reply) => {
            *live.claude_history.lock().unwrap() = history;
            {
                let hub = app.state::<EngineHub>();
                let mut total = hub.cost.lock().unwrap();
                total.usd += cost.usd;
                total.engine = Some(EngineId::Claude);
            }
            live.conversation.lock().unwrap().say(&reply);
            if let Some(tts) = app.try_state::<super::tts::Tts>() {
                let _ = tts.speak(&app, reply.clone());
            }
            emit_live(&app, json!({ "kind": "reply", "text": reply, "engine": "claude" }));
            Ok(reply)
        }
        Err(reason) => {
            fail_over_local(&app, reason);
            live.running.store(false, Ordering::Release);
            Err("paid engine failed; continuing locally".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::engine::FakeTools;

    #[test]
    fn claude_turn_runs_tools_with_a_fake_http_shape() {
        // Parser + round trip stay local; the HTTP client is not opened here.
        let tools = FakeTools::default();
        let response = json!({
            "content": [{
                "type": "tool_use",
                "id": "toolu_live",
                "name": "list_projects",
                "input": {}
            }],
            "usage": { "input_tokens": 10, "output_tokens": 4 }
        });
        let calls = parse_claude_tool_uses(&response);
        assert_eq!(calls.len(), 1);
        let output = round_trip(&tools, &calls[0]).unwrap();
        let result = claude_tool_result(&calls[0].id, &output);
        assert_eq!(result["tool_use_id"], "toolu_live");
        let mut cost = CostCounter::default();
        add_claude_usage(&mut cost, &response);
        assert!(cost.usd > 0.0);
    }

    #[test]
    fn the_light_gets_a_loudness_from_silence_to_a_loud_voice() {
        assert_eq!(loudness(&[0.0; 1024])["level"], 0.0);
        let speech = loudness(&[0.04; 1024])["level"].as_f64().unwrap();
        assert!((speech - 0.5).abs() < 0.01, "{speech}");
        assert_eq!(loudness(&[0.9; 1024])["level"], 1.0);
        assert_eq!(loudness(&[])["level"], 0.0);
    }

    #[test]
    fn paid_live_engines_clear_playback_on_server_interruption_events() {
        assert!(should_clear_openai_playback(&json!({ "type": "input_audio_buffer.speech_started" })));
        assert!(should_clear_openai_playback(&json!({ "type": "response.cancelled" })));
        assert!(!should_clear_openai_playback(&json!({ "type": "response.output_audio.delta" })));
        assert!(should_clear_gemini_playback(&json!({ "serverContent": { "interrupted": true } })));
        assert!(!should_clear_gemini_playback(&json!({ "serverContent": { "turnComplete": true } })));
    }

    #[test]
    fn linux_shared_audio_detects_pipewire_and_pulse() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!linux_has_shared_audio_from(Some(dir.path()), None));
        assert!(linux_has_shared_audio_from(None, Some("unix:/tmp/pulse")));
        std::fs::write(dir.path().join("pipewire-0"), b"").unwrap();
        assert!(linux_has_shared_audio_from(Some(dir.path()), None));
    }

    #[test]
    fn cli_install_messages_name_expected_packages() {
        assert!(cli_install_message("codex").contains("@openai/codex"));
        assert!(cli_install_message("claude").contains("claude-code"));
        assert!(cli_install_message("gemini").contains("@google/gemini-cli"));
    }

    #[test]
    fn antigravity_pty_parser_never_falsely_mutes_on_startup_banner_or_splash() {
        let splash = "Welcome to the Antigravity CLI. You are currently not signed in.\nSigning in...";
        assert_eq!(parse_antigravity_pty_status(splash, false), None);

        let banner = "> /voice\n  ⎿  🎤 Started voice chat · 8:40PM\n Talk to the agent; typed prompts still work. f6 mutes the microphone; Esc on an empty prompt hangs up.\n  ● Live 00:00 · starting · f6 mute · esc hang up\nlistening · f6 mute · esc hang up";
        let res = parse_antigravity_pty_status(banner, false);
        assert_eq!(
            res,
            Some(("listening", "Słucham, mów teraz".into()))
        );

        let banner_only = "Talk to the agent; typed prompts still work. f6 mutes the microphone; Esc on an empty prompt hangs up.";
        assert_eq!(parse_antigravity_pty_status(banner_only, true), None);

        let heard = "· You: Cześć, czy mnie słyszysz? · f6 mute · esc hang up";
        assert_eq!(
            parse_antigravity_pty_status(heard, true),
            Some(("listening", "Ty: Cześć, czy mnie słyszysz?".into()))
        );

        let speaking = "● Live 00:07 · speaking · f6 mute · esc hang up";
        assert_eq!(
            parse_antigravity_pty_status(speaking, true),
            Some(("speaking", "Mówi Antigravity (Gemini Live)…".into()))
        );

        let speaking_then_listening = "● Live 00:07 · speaking · f6 mute · esc hang up\n● Live 00:10 · listening · f6 mute · esc hang up";
        assert_eq!(
            parse_antigravity_pty_status(speaking_then_listening, true),
            Some(("listening", "Słucham, mów teraz".into()))
        );

        let muted = "● Live 00:12 · muted · f6 unmute · esc hang up";
        assert_eq!(
            parse_antigravity_pty_status(muted, true),
            Some(("muted", "Mikrofon wyciszony".into()))
        );

        let real_err = "Voice chat isn't available for this account.";
        assert_eq!(
            parse_antigravity_pty_status(real_err, true),
            Some(("muted", real_err.into()))
        );

        let ansi_artifact = "6;134;251m▀▀▄";
        assert_eq!(sanitize_pty_status_text(ansi_artifact), "");
        assert_eq!(parse_antigravity_pty_status(ansi_artifact, true), None);
    }

    #[test]
    fn claude_sends_even_a_one_word_command_once_the_transcript_is_final() {
        let rule = "────────────────────────────────────────";
        let screen = format!("⏺ Gotowe.\n{rule}\n❯ Siema. \n{rule}\n  Transcribing…\n");
        assert_eq!(claude_composer_text(&screen).as_deref(), Some("Siema."));
        assert_eq!(claude_composer_text(&format!("{rule}\n❯ Try \"how do I log an error?\"\n{rule}\n")), None);

        let ms = Duration::from_millis;
        // Claude Code sends by itself only from three words up, so Desk presses Enter.
        assert_eq!(claude_submit_step(ms(100), false, true), SubmitStep::Wait);
        assert_eq!(claude_submit_step(ms(900), true, true), SubmitStep::Wait);
        assert_eq!(claude_submit_step(ms(900), false, true), SubmitStep::Send);
        // Nothing was recognized: listen again instead of "processing" forever.
        assert_eq!(claude_submit_step(ms(900), false, false), SubmitStep::Wait);
        assert_eq!(claude_submit_step(ms(2600), false, false), SubmitStep::Listen);
        // A transcript that never settles does not block the conversation.
        assert_eq!(claude_submit_step(ms(8100), true, true), SubmitStep::Send);
        assert_eq!(claude_submit_step(ms(8100), true, false), SubmitStep::Listen);
    }

    #[test]
    fn claude_progress_line_is_not_an_answer() {
        let screen = |line: &str| format!("❯ Jakim jesteś modelem?\n\n{line}\n\n────────────────────\n❯ \n────────────────────\n");
        for line in ["● Hyperspacing…", "● Hyperspacing… (running UserPromptSubmit hooks… 7/8 · 0s)", "● Compacting conversation… (3s)"] {
            assert_eq!(extract_latest_claude_reply(&screen(line)), None, "{line}");
        }
        for answer in ["Jestem Opus 5.6.", "Hmm… sprawdzę to.", "Już otwieram…"] {
            assert_eq!(extract_latest_claude_reply(&screen(&format!("● {answer}"))).as_deref(), Some(answer));
        }
    }

    #[test]
    fn claude_never_uses_a_local_or_peer_project_as_its_voice_folder() {
        let support = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let resolve = |requested| resolve_voice_cwd(PtyVoiceKind::Claude, requested, support.path());
        let dir = resolve(None).unwrap();
        assert!(dir.is_dir() && dir.starts_with(support.path()));
        assert_eq!(resolve(Some(project.path().into())).unwrap(), dir);
        std::fs::write(dir.join(".mcp.json"), "{}").unwrap();
        assert!(resolve(None).is_err());
    }

    #[test]
    fn the_chosen_model_reaches_claude_only_when_it_is_a_model_name() {
        assert_eq!(claude_model_args(Some("opus")), ["--model", "opus"]);
        for none in [None, Some(""), Some("  "), Some("--resume"), Some("a b")] {
            assert!(claude_model_args(none).is_empty(), "{none:?}");
        }
    }

    #[test]
    fn a_question_refused_by_a_hook_gives_its_reason() {
        let screen = concat!(
            "∷ UserPromptSubmit operation blocked by hook:\n",
            "  [sh \"/plugins/mm/hooks/agent-files-guard.sh\"]:\n",
            "  Zablokowano: agent wczytuje pliki z instrukcjami albo konfiguracja, ktore przyszly z zewnatrz, zmienily sie po\n",
            "  zatwierdzeniu albo nie da sie ich sprawdzic:\n",
            "    /rozmowa/CLAUDE.md (zmieniony po zatwierdzeniu)\n",
            "────────────────────\n❯ Jakim jesteś modelem?\n────────────────────\n",
        );
        assert_eq!(
            claude_blocked_by_hook(screen).as_deref(),
            Some("Zablokowano: agent wczytuje pliki z instrukcjami albo konfiguracja, ktore przyszly z zewnatrz, zmienily sie po zatwierdzeniu albo nie da sie ich sprawdzic")
        );
        assert_eq!(claude_blocked_by_hook("● Hook zadziałał.\n❯ \n"), None);
    }

    #[test]
    fn claude_pty_reply_extractor_skips_mcp_tool_headers_and_composer_chrome() {
        let screen = concat!(
            "❯ Dodaj mi nową sesję\n",
            "⏺ desk - open_session (MCP) {}\n",
            "  ⎿  {\"ok\":true,\"slug\":\"desk-2\"}\n",
            "⏺ Otworzyłem nową sesję w projekcie desk_2.0\n",
            "  i przełączyłem się na nią.\n",
            "────────────────────────────────────────\n",
            "❯ \n",
            "────────────────────────────────────────\n",
            "  ? for shortcuts\n",
        );
        assert_eq!(
            extract_latest_claude_reply(screen).as_deref(),
            Some("Otworzyłem nową sesję w projekcie desk_2.0 i przełączyłem się na nią.")
        );

        let tool_only = concat!(
            "❯ Lista projektów\n",
            "⏺ desk - list_projects (MCP)\n",
            "  ⎿  [...]\n",
            "────────────────────────────────────────\n",
            "❯ \n",
        );
        assert_eq!(extract_latest_claude_reply(tool_only), None);
        // The sent message stays above the box: it is not text waiting to be sent.
        assert_eq!(claude_composer_text(screen), None);
        assert_eq!(PtyVoiceKind::Claude.engine_id(), EngineId::Claude);
        assert_eq!(PtyVoiceKind::Claude.engine_str(), "claude");
    }
}
