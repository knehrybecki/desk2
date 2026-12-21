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
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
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
    stop: Mutex<Option<Arc<AtomicBool>>>,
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
            stop: Mutex::new(None),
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
}

impl PtyVoiceKind {
    fn engine_id(self) -> EngineId {
        match self {
            Self::Antigravity => EngineId::Gemini,
            Self::Codex => EngineId::Openai,
        }
    }

    fn engine_str(self) -> &'static str {
        match self {
            Self::Antigravity => "gemini",
            Self::Codex => "openai",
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

fn run_pty_voice(
    app: AppHandle,
    kind: PtyVoiceKind,
    bin: PathBuf,
    stop: Arc<AtomicBool>,
    input_rx: mpsc::Receiver<String>,
) -> Result<(), String> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: 40,
            cols: 120,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Nie udało się utworzyć PTY dla głosu: {e}"))?;

    let cwd = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let mut cmd = CommandBuilder::new(&bin);
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("LANG", "pl_PL.UTF-8");
    cmd.env("LC_ALL", "pl_PL.UTF-8");
    let home_bin = cwd.join(".local/bin");
    let base_path = std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin:/usr/sbin:/sbin".into());
    cmd.env(
        "PATH",
        format!("{}:/opt/homebrew/bin:/usr/local/bin:{base_path}", home_bin.display()),
    );
    // Attach a live Desk MCP lease (including `computer_control`) so native background
    // voice sessions can inspect projects/sessions and control approved apps with zero API keys.
    let _mcp_lease = app
        .try_state::<crate::mcp::AppMcp>()
        .and_then(|mcp| {
            let agent = match kind {
                PtyVoiceKind::Antigravity => "gemini",
                PtyVoiceKind::Codex => "codex",
            };
            let chat_id = format!("voice-live-{agent}-{}", std::process::id());
            mcp.0
                .register_chat_session(
                    &chat_id,
                    agent,
                    &cwd.to_string_lossy(),
                    &cwd,
                    &[],
                    crate::chat::Permission::Ask,
                )
                .ok()
                .flatten()
        });
    if let Some((ref chat_mcp, _)) = _mcp_lease {
        for (k, v) in &chat_mcp.env {
            cmd.env(k, v);
        }
        for arg in &chat_mcp.args {
            cmd.arg(arg);
        }
    }
    match kind {
        PtyVoiceKind::Antigravity => {
            cmd.arg("--no-server");
        }
        PtyVoiceKind::Codex => {
            cmd.args(["-c", "check_for_update_on_startup=false"]);
        }
    }

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Nie udało się uruchomić procesu głosowego: {e}"))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Błąd odczytu PTY głosu: {e}"))?;
    let writer = Arc::new(Mutex::new(
        pair.master
            .take_writer()
            .map_err(|e| format!("Błąd zapisu PTY głosu: {e}"))?,
    ));

    let ready = Arc::new(AtomicBool::new(false));
    let voice_started = Arc::new(AtomicBool::new(false));
    let voice_listening = Arc::new(AtomicBool::new(false));
    let reader_ready = ready.clone();
    let reader_started = voice_started.clone();
    let reader_listening = voice_listening.clone();
    let reader_stop = stop.clone();
    let reader_writer = writer.clone();
    let reader_app = app.clone();
    let engine_name = kind.engine_str();
    let log_path = crate::env::support_dir().join("voice-live-pty.log");
    let _ = std::fs::write(&log_path, format!("=== start {engine_name} ===\n"));
    let _reader_thread = std::thread::Builder::new()
        .name("voice-live-pty-rx".into())
        .spawn(move || {
            let mut buf = [0u8; 4096];
            let mut last_state = String::new();
            let mut acc_lower = String::new();
            while !reader_stop.load(Ordering::Acquire) {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = &buf[..n];
                        // Reply to terminal cursor-position queries (`CSI 6 n`) used by Codex TUI.
                        if chunk.windows(4).any(|w| w == b"\x1b[6n")
                            && let Ok(mut w) = reader_writer.lock()
                        {
                            let _ = w.write_all(b"\x1b[1;1R");
                            let _ = w.flush();
                        }
                        let clean = strip_ansi_bytes(chunk);
                        if let Ok(mut f) = std::fs::OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(&log_path)
                        {
                            let _ = f.write_all(clean.as_bytes());
                        }
                        let lower = clean.to_ascii_lowercase();
                        acc_lower.push_str(&lower);
                        if acc_lower.len() > 8192 {
                            let cut = acc_lower.len() - 4096;
                            acc_lower.drain(..cut);
                        }
                        match kind {
                            PtyVoiceKind::Antigravity => {
                                // Wait until Google sign-in has completed (never trigger while still "signing in").
                                if acc_lower.contains("auto mode")
                                    || acc_lower.contains("google ai")
                                    || (acc_lower.contains("for shortcuts") && acc_lower.contains("gemini "))
                                {
                                    reader_ready.store(true, Ordering::Release);
                                }
                                if lower.contains("started voice chat") || lower.contains("listening") {
                                    reader_started.store(true, Ordering::Release);
                                }
                                if lower.contains("listening") {
                                    reader_listening.store(true, Ordering::Release);
                                }
                                let next = if lower.contains("isn't available")
                                    || lower.contains("permission")
                                    || lower.contains("microphone")
                                    || lower.contains("failed to start voice")
                                    || lower.contains("not signed in")
                                {
                                    let line = clean
                                        .lines()
                                        .map(str::trim)
                                        .find(|l| !l.is_empty() && l.len() > 8)
                                        .unwrap_or("Błąd uruchamiania głosu Antigravity");
                                    Some(("muted", line.to_string()))
                                } else if lower.contains("speaking") {
                                    Some(("speaking", "Mówi Antigravity (Gemini Live)…".into()))
                                } else if let Some(idx) = clean.find("You:") {
                                    let heard = clean[idx + 4..]
                                        .split('·')
                                        .next()
                                        .unwrap_or("")
                                        .trim();
                                    if !heard.is_empty() {
                                        Some(("listening", format!("Ty: {heard}")))
                                    } else {
                                        None
                                    }
                                } else if lower.contains("listening") || lower.contains("started voice chat") {
                                    Some(("listening", "Słucham po polsku — mów teraz (Antigravity Live)".into()))
                                } else if lower.contains("thinking") || lower.contains("generating") {
                                    Some(("thinking", "Antigravity myśli…".into()))
                                } else if lower.contains("muted") {
                                    Some(("muted", "Mikrofon wyciszony (Antigravity)".into()))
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
                            PtyVoiceKind::Codex => {
                                if acc_lower.contains("ask codex") || acc_lower.contains("for shortcuts") {
                                    reader_ready.store(true, Ordering::Release);
                                }
                                if lower.contains("/voice stop") || (lower.contains("mic") && lower.contains("codex")) {
                                    reader_started.store(true, Ordering::Release);
                                    reader_listening.store(true, Ordering::Release);
                                }
                                let next: Option<(&str, String)> = if lower.contains("connecting") {
                                    Some(("thinking", "Łączę z natywnym głosem Codex…".into()))
                                } else if lower.contains("/voice stop") || (lower.contains("mic") && lower.contains("codex")) {
                                    Some(("listening", "Słucham po polsku — mów teraz (Codex Voice)".into()))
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
                        }
                    }
                    Err(_) => break,
                }
            }
        });

    // Wait for CLI authentication & TUI prompt before triggering built-in `/voice`.
    let wait_start = std::time::Instant::now();
    while !stop.load(Ordering::Acquire)
        && !ready.load(Ordering::Acquire)
        && wait_start.elapsed() < Duration::from_secs(7)
    {
        std::thread::sleep(Duration::from_millis(100));
    }
    if !stop.load(Ordering::Acquire) {
        std::thread::sleep(Duration::from_millis(450));
        if let Ok(mut w) = writer.lock() {
            let _ = w.write_all(b"/voice");
            let _ = w.flush();
        }
        std::thread::sleep(Duration::from_millis(450));
        if let Ok(mut w) = writer.lock() {
            let _ = w.write_all(b"\r");
            let _ = w.flush();
        }
        // Wait for `listening` (up to 5s), retrying `/voice` once if sign-in wasn't finished.
        let listen_wait = std::time::Instant::now();
        while !stop.load(Ordering::Acquire)
            && !voice_listening.load(Ordering::Acquire)
            && listen_wait.elapsed() < Duration::from_millis(5000)
        {
            if !voice_started.load(Ordering::Acquire)
                && listen_wait.elapsed() > Duration::from_millis(2200)
                && listen_wait.elapsed() < Duration::from_millis(2350)
            {
                if let Ok(mut w) = writer.lock() {
                    let _ = w.write_all(b"\x15/voice");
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
        // Do NOT inject a chat text message after `/voice` starts — Gemini Live treats
        // typed messages mid-call as user text and reads back meta-acknowledgments
        // ("widzę że podesłałeś tę wiadomość..."). Native voice switches to Polish
        // automatically on the first spoken Polish word with zero startup delay.
    }

    while !stop.load(Ordering::Acquire) {
        if let Ok(Some(_)) = child.try_wait() {
            break;
        }
        match input_rx.recv_timeout(Duration::from_millis(120)) {
            Ok(msg) => {
                if let Ok(mut w) = writer.lock() {
                    if msg == "__MUTE__" {
                        match kind {
                            PtyVoiceKind::Antigravity => {
                                let _ = w.write_all(b"\x1b[17~"); // F6 mute toggle
                            }
                            PtyVoiceKind::Codex => {}
                        }
                    } else if !msg.trim().is_empty() {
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

    // Hang up cleanly before killing the background PTY process.
    if let Ok(mut w) = writer.lock() {
        match kind {
            PtyVoiceKind::Antigravity => {
                let _ = w.write_all(b"\x1b[18~\x1b"); // F7 hang up + Esc
            }
            PtyVoiceKind::Codex => {
                let _ = w.write_all(b"/voice stop\r");
            }
        }
        let _ = w.flush();
    }
    std::thread::sleep(Duration::from_millis(250));
    drop(writer);
    drop(pair.master);
    let _ = child.kill();
    let _ = child.wait();
    Ok(())
}

fn start_pty_voice(app: &AppHandle, live: &LiveHub, kind: PtyVoiceKind, bin: PathBuf) -> Result<EngineStatus, String> {
    // Stop any local Desk mic capture (Rozmowa / Wake / Call) so it never transcribes
    // Antigravity/Codex's own loudspeaker audio as user messages.
    super::stop(app, false);
    let stop = Arc::new(AtomicBool::new(false));
    let (tx, rx) = mpsc::channel::<String>();
    *live.stop.lock().unwrap() = Some(stop.clone());
    *live.pty_tx.lock().unwrap() = Some(tx);
    live.running.store(true, Ordering::Release);
    *live.conversation.lock().unwrap() = LiveConversation::start(kind.engine_id());
    live.claude_history.lock().unwrap().clear();
    let engine = kind.engine_str();
    let initial_text = match kind {
        PtyVoiceKind::Antigravity => "Uruchamiam natywny głos Antigravity (Google Live)…",
        PtyVoiceKind::Codex => "Uruchamiam natywny głos Codex (ChatGPT)…",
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
            let res = run_pty_voice(handle.clone(), kind, bin, stop.clone(), rx);
            if let Some(hub) = handle.try_state::<LiveHub>() {
                hub.running.store(false, Ordering::Release);
                *hub.pty_tx.lock().unwrap() = None;
            }
            if let Err(err) = res
                && !stop.load(Ordering::Acquire)
            {
                emit_live(
                    &handle,
                    json!({
                        "kind": "fallback",
                        "engine": "local",
                        "text": err,
                        "dropped": false,
                    }),
                );
            } else if !stop.load(Ordering::Acquire) {
                emit_live(&handle, json!({ "kind": "stop" }));
            }
        })
        .map_err(|e| e.to_string())?;
    let mut st = current_status(app);
    st.active = kind.engine_id();
    Ok(st)
}

fn emit_live(app: &AppHandle, payload: Value) {
    crate::freefall::emit_ui(app, "voice://live", payload);
}

fn current_status(app: &AppHandle) -> EngineStatus {
    let hub = app.state::<EngineHub>();
    let choice = *hub.choice.lock().unwrap();
    let cost = hub.cost.lock().unwrap().clone();
    let local_ready = app
        .try_state::<super::model::WhisperModel>()
        .map(|m| m.installed())
        .unwrap_or(false)
        || app
            .try_state::<super::model::Model>()
            .map(|m| m.installed())
            .unwrap_or(false);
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
        "codex" | "codex-fast" | "openai" => tr!(
            "Wymagana aplikacja/CLI: Codex (OpenAI). Zainstaluj przez: npm install -g @openai/codex (lub brew install --cask codex), zaloguj się przez `codex login` i spróbuj ponownie.",
            "Required CLI/app: Codex (OpenAI). Install via `npm install -g @openai/codex` (or `brew install --cask codex`), sign in with `codex login`, and try again."
        )
        .into(),
        "claude" => tr!(
            "Wymagana aplikacja/CLI: Claude Code. Zainstaluj przez: brew install --cask claude-code (lub https://claude.ai/download), zaloguj się przez `claude` i spróbuj ponownie.",
            "Required CLI/app: Claude Code. Install via `brew install --cask claude-code` (or https://claude.ai/download), sign in with `claude`, and try again."
        )
        .into(),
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

fn parse_codex_audio_delta(msg: &Value) -> Option<(String, u32)> {
    if msg.get("method").and_then(Value::as_str) != Some("thread/realtime/outputAudio/delta") {
        return None;
    }
    let audio = msg.pointer("/params/audio")?;
    let data = audio.get("data").and_then(Value::as_str)?.to_string();
    let sample_rate = audio
        .get("sampleRate")
        .and_then(Value::as_u64)
        .filter(|&r| r > 0)
        .unwrap_or(24_000) as u32;
    Some((data, sample_rate))
}

fn parse_codex_transcript(msg: &Value) -> Option<(&str, &str, bool)> {
    let method = msg.get("method").and_then(Value::as_str)?;
    match method {
        "thread/realtime/transcript/delta" => {
            let role = msg.pointer("/params/role").and_then(Value::as_str).unwrap_or("assistant");
            let text = msg.pointer("/params/delta").and_then(Value::as_str)?;
            Some((role, text, false))
        }
        "thread/realtime/transcript/done" => {
            let role = msg.pointer("/params/role").and_then(Value::as_str).unwrap_or("assistant");
            let text = msg.pointer("/params/text").and_then(Value::as_str)?;
            Some((role, text, true))
        }
        _ => None,
    }
}

fn write_rpc_line(stdin: &mut impl std::io::Write, payload: &Value) -> Result<(), String> {
    let line = payload.to_string();
    stdin
        .write_all(line.as_bytes())
        .and_then(|_| stdin.write_all(b"\n"))
        .and_then(|_| stdin.flush())
        .map_err(|e| format!("Codex Live zapis RPC: {e}"))
}

fn wait_rpc_response(
    rx: &mpsc::Receiver<Value>,
    expected_id: u64,
    stop: &AtomicBool,
    timeout: Duration,
) -> Result<Value, String> {
    let deadline = std::time::Instant::now() + timeout;
    while !stop.load(Ordering::Acquire) {
        let rem = deadline.saturating_duration_since(std::time::Instant::now());
        if rem.is_zero() {
            return Err("Przekroczono czas uruchomienia Codex Live".into());
        }
        match rx.recv_timeout(rem.min(Duration::from_millis(100))) {
            Ok(msg) => {
                if msg.get("id").and_then(Value::as_u64) == Some(expected_id) {
                    if let Some(err) = msg.get("error").filter(|e| !e.is_null()) {
                        let text = err
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("Błąd Codex Live");
                        return Err(text.to_string());
                    }
                    return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("Proces codex app-server zakończył pracę podczas startu".into());
            }
        }
    }
    Err("Anulowano uruchomienie Codex Live".into())
}

fn run_codex_realtime(
    app: AppHandle,
    codex_bin: PathBuf,
    stop: Arc<AtomicBool>,
) -> Result<(), String> {
    let cwd = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let mut cmd = Command::new(&codex_bin);
    cmd.args(["app-server", "--enable", "realtime_conversation"])
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let mut child: Child = cmd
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

    let (msg_tx, msg_rx) = mpsc::sync_channel::<Value>(128);
    let _reader = std::thread::Builder::new()
        .name("voice-live-codex-rx".into())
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

    let outcome = (|| -> Result<(), String> {
        write_rpc_line(
            &mut stdin,
            &json!({
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": { "name": "desk", "version": env!("CARGO_PKG_VERSION") },
                    "capabilities": { "experimentalApi": true }
                }
            }),
        )?;
        let _ = wait_rpc_response(&msg_rx, 1, &stop, Duration::from_secs(10))?;
        write_rpc_line(&mut stdin, &json!({ "method": "initialized", "params": {} }))?;

        write_rpc_line(
            &mut stdin,
            &json!({
                "id": 2,
                "method": "thread/start",
                "params": {
                    "cwd": cwd.to_string_lossy(),
                    "approvalPolicy": "on-request",
                    "sandbox": "workspace-write"
                }
            }),
        )?;
        let thread_res = wait_rpc_response(&msg_rx, 2, &stop, Duration::from_secs(10))?;
        let thread_id = thread_res
            .pointer("/thread/id")
            .and_then(Value::as_str)
            .ok_or_else(|| "Codex app-server nie zwrócił thread.id".to_string())?
            .to_string();

        write_rpc_line(
            &mut stdin,
            &json!({
                "id": 3,
                "method": "thread/realtime/start",
                "params": {
                    "threadId": thread_id,
                    "outputModality": "audio",
                    "prompt": "Jesteś asystentem głosowym Desk. Rozmawiaj naturalnie po polsku, krótko i konkretnie."
                }
            }),
        )?;
        let _ = wait_rpc_response(&msg_rx, 3, &stop, Duration::from_secs(15))?;
        // Wait for the real `thread/realtime/started` confirmation so auth/tier errors
        // (e.g. "realtime conversation requires API key auth") never silently hang the mic.
        let started_deadline = std::time::Instant::now() + Duration::from_secs(8);
        let mut realtime_confirmed = false;
        while !stop.load(Ordering::Acquire) && std::time::Instant::now() < started_deadline {
            match msg_rx.recv_timeout(Duration::from_millis(100)) {
                Ok(msg) => match msg.get("method").and_then(Value::as_str) {
                    Some("thread/realtime/started") => {
                        realtime_confirmed = true;
                        break;
                    }
                    Some("thread/realtime/error") => {
                        let err = msg
                            .pointer("/params/message")
                            .and_then(Value::as_str)
                            .unwrap_or("Codex Realtime wymaga klucza API");
                        return Err(err.to_string());
                    }
                    Some("thread/realtime/closed") => {
                        return Err("Codex Realtime zamknął sesję (brak dostępu lub klucza API)".into());
                    }
                    _ => {}
                },
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("Proces codex app-server zakończył pracę".into());
                }
            }
        }
        if !realtime_confirmed {
            return Err("Codex Realtime nie potwierdził startu (wymaga klucza API OpenAI)".into());
        }

        let playback = Playback::start(&app, OutputSource::Live, stop.clone()).ok();
        let (pcm_tx, pcm_rx) = mpsc::sync_channel::<Vec<u8>>(24);
        start_mic(stop.clone(), 24_000, pcm_tx)?;

        let mut seq: u64 = 10;
        let mut assistant_speaking = false;

        while !stop.load(Ordering::Acquire) {
            while let Ok(pcm) = pcm_rx.try_recv() {
                if pcm.is_empty() {
                    continue;
                }
                seq += 1;
                let b64 = base64::engine::general_purpose::STANDARD.encode(&pcm);
                if write_rpc_line(
                    &mut stdin,
                    &json!({
                        "id": seq,
                        "method": "thread/realtime/appendAudio",
                        "params": {
                            "threadId": thread_id,
                            "audio": {
                                "data": b64,
                                "sampleRate": 24000,
                                "numChannels": 1
                            }
                        }
                    }),
                )
                .is_err()
                {
                    return Err("Połączenie audio z Codex Live zostało przerwane".into());
                }
            }

            match msg_rx.recv_timeout(Duration::from_millis(20)) {
                Ok(msg) => {
                    if let Some((b64, sample_rate)) = parse_codex_audio_delta(&msg) {
                        if let (Some(player), Ok(bytes)) = (
                            playback.as_ref(),
                            base64::engine::general_purpose::STANDARD.decode(&b64),
                        ) {
                            if !assistant_speaking {
                                assistant_speaking = true;
                                super::tts::emit_speaking(&app, "start", "");
                            }
                            player.push_pcm16_le(&bytes, sample_rate);
                        }
                        continue;
                    }
                    if let Some((role, text, done)) = parse_codex_transcript(&msg) {
                        if role == "assistant" {
                            emit_live(
                                &app,
                                json!({
                                    "kind": "reply",
                                    "text": text,
                                    "done": done,
                                    "engine": "openai",
                                }),
                            );
                            if done && assistant_speaking {
                                assistant_speaking = false;
                                super::tts::emit_speaking(&app, "end", text);
                            }
                        } else if done && !text.trim().is_empty() {
                            emit_live(
                                &app,
                                json!({
                                    "kind": "user",
                                    "text": text,
                                    "engine": "openai",
                                }),
                            );
                        }
                        continue;
                    }
                    match msg.get("method").and_then(Value::as_str) {
                        Some("thread/realtime/error") => {
                            let err = msg
                                .pointer("/params/message")
                                .and_then(Value::as_str)
                                .unwrap_or("Błąd sesji Codex Live");
                            return Err(err.to_string());
                        }
                        Some("thread/realtime/closed") => {
                            break;
                        }
                        _ => {}
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }

        if assistant_speaking {
            super::tts::emit_speaking(&app, "end", "");
        }
        seq += 1;
        let _ = write_rpc_line(
            &mut stdin,
            &json!({
                "id": seq,
                "method": "thread/realtime/stop",
                "params": { "threadId": thread_id }
            }),
        );
        Ok(())
    })();

    drop(stdin);
    super::tts::kill_process_tree(child);
    outcome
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
            "system": "You are Desk, a voice assistant. Speak briefly. Use Desk tools to inspect projects and sessions, and computer_control when it is listed. Never invent tool results.",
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
pub fn voice_live_start(app: AppHandle, provider: Option<String>) -> Result<EngineStatus, String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err("Desk jest zablokowany".into());
    }
    let live = app.state::<LiveHub>();
    if let Some(prev) = live.stop.lock().unwrap().take() {
        prev.store(true, Ordering::Release);
    }
    *live.pty_tx.lock().unwrap() = None;

    if let Some(raw_provider) = provider.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let norm = raw_provider.to_ascii_lowercase();
        match norm.as_str() {
            "codex" | "openai" => {
                let codex_bin = check_cli_installed("codex")?;
                // Launch Codex's own native `/voice` session in a background PTY (zero API key!).
                return start_pty_voice(&app, &live, PtyVoiceKind::Codex, codex_bin);
            }
            "codex-fast" => {
                let _ = check_cli_installed("codex")?;
                let mut st = current_status(&app);
                st.active = EngineId::Local;
                return Ok(st);
            }
            "claude" => {
                let _ = check_cli_installed("claude")?;
                let mut st = current_status(&app);
                st.active = EngineId::Local;
                return Ok(st);
            }
            "gemini" => {
                // Prefer Antigravity (`agy`) native `/voice live` (real Google Gemini Live voice, zero API key!).
                if let Some(agy_bin) = crate::agents::which("agy") {
                    return start_pty_voice(&app, &live, PtyVoiceKind::Antigravity, agy_bin);
                }
                let _ = check_cli_installed("gemini")?;
                let mut st = current_status(&app);
                st.active = EngineId::Local;
                return Ok(st);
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
    live.running.store(false, Ordering::Release);
    *live.pty_tx.lock().unwrap() = None;
    if let Some(stop) = live.stop.lock().unwrap().take() {
        stop.store(true, Ordering::Release);
    }
    emit_live(&app, json!({ "kind": "stop" }));
}

#[tauri::command]
pub fn voice_live_text(app: AppHandle, text: String) -> Result<String, String> {
    let live = app.state::<LiveHub>();
    if !live.running.load(Ordering::Acquire) {
        return Err("live conversation is not running".into());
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
    fn codex_realtime_notification_parsers_extract_audio_and_transcripts() {
        let audio = json!({
            "method": "thread/realtime/outputAudio/delta",
            "params": {
                "threadId": "thr_1",
                "audio": { "data": "AAAA", "sampleRate": 24000, "numChannels": 1 }
            }
        });
        assert_eq!(parse_codex_audio_delta(&audio), Some(("AAAA".into(), 24_000)));

        let delta = json!({
            "method": "thread/realtime/transcript/delta",
            "params": { "threadId": "thr_1", "role": "assistant", "delta": "Cześć " }
        });
        assert_eq!(parse_codex_transcript(&delta), Some(("assistant", "Cześć ", false)));

        let done = json!({
            "method": "thread/realtime/transcript/done",
            "params": { "threadId": "thr_1", "role": "user", "text": "Otwórz projekt" }
        });
        assert_eq!(parse_codex_transcript(&done), Some(("user", "Otwórz projekt", true)));

        assert!(cli_install_message("codex").contains("@openai/codex"));
        assert!(cli_install_message("claude").contains("claude-code"));
        assert!(cli_install_message("gemini").contains("@google/gemini-cli"));
    }
}
