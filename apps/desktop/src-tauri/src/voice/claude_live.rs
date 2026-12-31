//! The live conversation with Claude (Głos, the bar, "Hej Desk"): Claude Code in a hidden terminal, on a call.
//! Claude hears and speaks by itself; Desk says only that one can begin, and reads aloud answers to typed questions.

use crate::claude_call::{self as call, Phase, Said};
use super::live::{claude_blocked_by_hook, emit_live, refused_by_hook, VoiceMeter};
use super::native_dictate::{self, NativeDictateProvider, VtScreen};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde_json::json;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// Ctrl+X, then M.
const MUTE: &[u8] = b"\x18m";
const BOOT_LIMIT: Duration = Duration::from_secs(9);
const CALL_LIMIT: Duration = Duration::from_secs(10);

pub(super) enum Failed {
    Setup(String),
    Lost(String),
}

impl From<String> for Failed {
    fn from(reason: String) -> Self {
        Self::Lost(reason)
    }
}

pub(super) enum Outcome {
    Done,
    Dictate,
}

/// The same account, transcript and Desk tools stay attached if the call
/// command isn't supported and this terminal continues in hold-to-talk mode.
pub(super) struct Session {
    config: PathBuf,
    id: String,
}

impl Session {
    pub(super) fn configure(cmd: &mut CommandBuilder, home: &Path) -> Self {
        let env = native_dictate::live_claude_env();
        let config = env.iter().find(|(k, _)| k == "CLAUDE_CONFIG_DIR")
            .map(|(_, dir)| PathBuf::from(dir))
            .or_else(|| std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from))
            .unwrap_or_else(|| home.join(".claude"));
        env.iter().for_each(|(k, v)| cmd.env(k, v));
        let id = crate::mirror::launch::uuid_v4();
        cmd.args(["--session-id", &id]);
        Self { config, id }
    }
}

/// Claude Code in a terminal nobody sees: also `cloud::claude` starts its sessions in one.
pub(crate) struct Terminal {
    pub(super) screen: Arc<Mutex<String>>,
    pub(super) writer: Arc<Mutex<Box<dyn Write + Send>>>,
    pub(super) child: Box<dyn portable_pty::Child + Send + Sync>,
    _master: Box<dyn portable_pty::MasterPty + Send>,
}

impl Terminal {
    pub(super) fn spawn(cmd: CommandBuilder, rows: u16, cols: u16) -> Result<(Self, Box<dyn Read + Send>), String> {
        let size = PtySize { rows, cols, pixel_width: 0, pixel_height: 0 };
        let pair = native_pty_system().openpty(size)
            .map_err(|e| format!("{} {e}", tr!("Nie udało się otworzyć terminala.", "Could not open the terminal.")))?;
        let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = Arc::new(Mutex::new(pair.master.take_writer().map_err(|e| e.to_string())?));
        let child = pair.slave.spawn_command(cmd)
            .map_err(|e| format!("{} {e}", tr!("Nie udało się uruchomić programu.", "Could not start the program.")))?;
        let screen = Arc::new(Mutex::new(String::new()));
        Ok((Self { screen, writer, child, _master: pair.master }, reader))
    }

    pub(crate) fn open(cmd: CommandBuilder, rows: u16, cols: u16) -> Result<Self, String> {
        let (term, mut reader) = Self::spawn(cmd, rows, cols)?;
        let (shown, answers) = (term.screen.clone(), term.writer.clone());
        std::thread::Builder::new()
            .name("claude-call-screen".into())
            .spawn(move || {
                let mut vt = VtScreen::new(rows as usize, cols as usize);
                let mut buf = [0u8; 4096];
                while let Ok(n @ 1..) = reader.read(&mut buf) {
                    vt.feed(&buf[..n]);
                    // The program asks where the cursor is, and waits for the answer.
                    if buf[..n].windows(4).any(|w| w == b"\x1b[6n") {
                        let (row, col) = vt.cursor_pos_1based();
                        let mut w = answers.lock().unwrap_or_else(|e| e.into_inner());
                        let _ = write!(w, "\x1b[{row};{col}R").and_then(|()| w.flush());
                    }
                    *shown.lock().unwrap_or_else(|e| e.into_inner()) = vt.text();
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(term)
    }

    pub(crate) fn screen(&self) -> String {
        self.screen.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub(crate) fn ended(&mut self) -> bool {
        !matches!(self.child.try_wait(), Ok(None))
    }

    pub(crate) fn press(&self, keys: &[u8]) {
        let mut w = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        let _ = w.write_all(keys).and_then(|()| w.flush());
    }

    /// Enter comes a moment later: together with the text it would only add a line.
    fn submit(&self, text: &str) {
        self.press(text.as_bytes());
        std::thread::sleep(Duration::from_millis(350));
        self.press(b"\r");
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn status(app: &AppHandle, mode: &str, text: &str) {
    emit_live(app, json!({ "kind": "status", "engine": "claude", "mode": mode, "text": text }));
}

fn note(phase: Phase) -> &'static str {
    match phase {
        Phase::Connecting => tr!("Łączę głos…", "Connecting voice…"),
        Phase::Listening => tr!("Słucham, mów teraz", "Listening, speak now"),
        Phase::Thinking => tr!("Claude myśli…", "Claude is thinking…"),
        Phase::Speaking => tr!("Claude mówi…", "Claude is speaking…"),
        Phase::Muted => tr!("Mikrofon wyciszony", "Microphone muted"),
    }
}

fn speak(app: &AppHandle, text: &str) {
    if let Some(tts) = app.try_state::<super::tts::Tts>() {
        let _ = tts.speak_with_preference(app, text.into(), true);
    }
}

/// The first moment of a call. Claude listens already, and took Desk's own "Słucham." from the loudspeaker for the first
/// words of the person: it heard them as Chinese or English and answered so (2026-12-29). So it is deaf for that moment.
fn begin(app: &AppHandle, term: &Terminal, stop: &AtomicBool) -> Result<(), Failed> {
    let stopped = || stop.load(Ordering::Acquire);
    let muted = |on: bool| {
        let confirmed = || call::phase(&term.screen()).is_some_and(|phase| (phase == Phase::Muted) == on);
        if stopped() || confirmed() {
            return Ok(confirmed());
        }
        // This is a toggle. A blind retry could open the mic during Desk's greeting.
        term.press(MUTE);
        wait_for(stop, Duration::from_millis(900), || Ok(confirmed()))
    };
    let silent = muted(true)?;
    if stopped() {
        return Ok(());
    }
    term.press(call::IN_POLISH.as_bytes());
    pause(stop, Duration::from_millis(350));
    if stopped() {
        return Ok(());
    }
    term.press(b"\r");
    if silent && !stopped() && let Some(tts) = app.try_state::<super::tts::Tts>()
        && tts.speak_with_preference(app, call::READY.into(), true).is_ok()
    {
        // Enqueue marks speaking synchronously. A late greeting must never reach Claude.
        if !wait_for(stop, Duration::from_secs(4), || Ok(!tts.is_speaking()))? {
            tts.stop();
        }
        pause(stop, Duration::from_millis(250));
    }
    if !stopped() && call::phase(&term.screen()) == Some(Phase::Muted) && !muted(false)? && !stopped() {
        return Err(Failed::Lost(tr!("Claude nie włączył mikrofonu.", "Claude could not unmute the microphone.").into()));
    }
    Ok(())
}

fn pause(stop: &AtomicBool, duration: Duration) {
    let _ = wait_for(stop, duration, || Ok(false));
}

/// Sleeps, unless the conversation is over.
fn wait_for(stop: &AtomicBool, limit: Duration, mut done: impl FnMut() -> Result<bool, Failed>) -> Result<bool, Failed> {
    let started = Instant::now();
    while !stop.load(Ordering::Acquire) && started.elapsed() < limit {
        if done()? {
            return Ok(true);
        }
        std::thread::sleep(Duration::from_millis(40).min(limit.saturating_sub(started.elapsed())));
    }
    Ok(false)
}

fn startup_error(screen: &str, ended: bool) -> Option<Failed> {
    if let Some(what) = native_dictate::claude_needs_person(screen) {
        return Some(Failed::Setup(what));
    }
    if let Some(call::Problem::Other(reason)) = call::problem(screen) {
        return Some(Failed::Lost(reason.into()));
    }
    if screen.contains("unknown option") || screen.contains("unrecognized option") {
        return Some(Failed::Setup(tr!("Zaktualizuj Claude Code, aby korzystać z rozmów głosowych.", "Update Claude Code to use voice calls.").into()));
    }
    if let Some(e) = native_dictate::diagnose_cli_error(NativeDictateProvider::Claude, screen, "", None) {
        return Some(Failed::Lost(e));
    }
    ended.then(|| Failed::Lost(tr!("Claude Code zamknął się przed połączeniem.", "Claude Code exited before connecting.").into()))
}

pub(super) fn run(
    app: &AppHandle,
    term: &mut Terminal,
    session: Session,
    cwd: &Path,
    stop: &AtomicBool,
    input: &mpsc::Receiver<String>,
) -> Result<Outcome, Failed> {
    use std::collections::HashSet;
    use std::sync::LazyLock;
    static NO_CALLS: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Default::default);
    let Session { config, id } = session;
    let mut trusted = false;
    let ready = wait_for(stop, BOOT_LIMIT, || {
        let screen = term.screen();
        if let Some(e) = startup_error(&screen, term.ended()) {
            return Err(e);
        }
        let flags = native_dictate::inspect_screen(NativeDictateProvider::Claude, &screen, "");
        // Only Desk's private, empty voice folder. Never accept a project dialog.
        if flags.trust_dialog && !trusted {
            pause(stop, native_dictate::CLAUDE_TRUST_ACCEPT_DELAY);
            if !stop.load(Ordering::Acquire) && term.screen().contains("❯ No, exit") {
                term.press(b"\x1b[B");
                pause(stop, Duration::from_millis(160));
                if !stop.load(Ordering::Acquire) && term.screen().contains("❯ Yes, I trust") {
                    term.press(b"\r");
                    trusted = true;
                }
            }
        }
        Ok(flags.prompt_ready)
    })?;
    if stop.load(Ordering::Acquire) {
        return Ok(Outcome::Done);
    }
    if !ready {
        return Err(Failed::Lost(tr!("Claude Code nie uruchomił się w ciągu 9 s.", "Claude Code did not start within 9 seconds.").into()));
    }
    if NO_CALLS.lock().unwrap_or_else(|e| e.into_inner()).contains(&config) {
        return Ok(Outcome::Dictate);
    }
    status(app, "thinking", note(Phase::Connecting));
    term.press(call::START.as_bytes());
    // Wait for the composer to echo the command. An early Enter can insert a newline.
    let echoed = wait_for(stop, Duration::from_secs(2), || {
        let screen = term.screen();
        if let Some(e) = startup_error(&screen, term.ended()) {
            return Err(e);
        }
        Ok(call::composer(&screen) == Some(call::START))
    })?;
    if stop.load(Ordering::Acquire) {
        return Ok(Outcome::Done);
    }
    if !echoed {
        return Err(Failed::Lost(tr!("Claude Code nie przyjął polecenia rozmowy.", "Claude Code did not accept the call command.").into()));
    }
    term.press(b"\r");
    let mut unsupported = false;
    let connected = wait_for(stop, CALL_LIMIT, || {
        let screen = term.screen();
        if call::problem(&screen) == Some(call::Problem::NoCalls) && !term.ended() {
            unsupported = true;
            return Ok(true);
        }
        if let Some(e) = startup_error(&screen, term.ended()) {
            return Err(e);
        }
        Ok(matches!(call::phase(&screen), Some(Phase::Listening | Phase::Muted | Phase::Speaking | Phase::Thinking)))
    })?;
    if stop.load(Ordering::Acquire) {
        hang_up(term);
        return Ok(Outcome::Done);
    }
    if unsupported {
        NO_CALLS.lock().unwrap_or_else(|e| e.into_inner()).insert(config);
        return Ok(Outcome::Dictate);
    }
    if !connected {
        hang_up(term);
        return Err(Failed::Lost(tr!("Claude nie odebrał w ciągu 10 s. Sprawdź internet.", "Claude did not answer within 10 seconds. Check your connection.").into()));
    }

    let meter = VoiceMeter::start(app, false);
    meter.listen(true);
    let mut shown = Phase::Listening;
    let mut words = call::Tail::default();
    let mut transcript = None;
    // A typed question gets a written answer, which Claude does not read aloud.
    let mut typed = false;
    let mut written = String::new();
    // A question asked together with "Hej Desk" is the beginning already.
    let mut next = input.try_recv().ok();
    if next.is_none() {
        status(app, "thinking", tr!("Przygotowuję mikrofon…", "Preparing microphone…"));
        begin(app, term, stop)?;
    }
    if stop.load(Ordering::Acquire) {
        return Ok(Outcome::Done);
    }
    status(app, "listening", note(Phase::Listening));
    let mut missing: Option<Instant> = None;
    while !stop.load(Ordering::Acquire) {
        match next.take() {
            Some(text) if text == "__MUTE__" => term.press(MUTE),
            Some(text) if !text.trim().is_empty() => {
                let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
                status(app, "thinking", &format!("Ty: {line}"));
                (typed, written) = (true, String::new());
                term.submit(&line);
            }
            _ => {}
        }
        if term.ended() {
            return Err(Failed::Lost(tr!("Claude Code zakończył pracę.", "Claude Code exited.").into()));
        }
        let screen = term.screen();
        // The voice would go on talking by itself, while the session behind it does nothing.
        if let Some(reason) = claude_blocked_by_hook(&screen) {
            hang_up(term);
            return Err(Failed::Lost(refused_by_hook(&reason, cwd)));
        }
        match call::phase(&screen) {
            Some(phase) => {
                missing = None;
                if phase != shown {
                    shown = phase;
                    meter.listen(phase != Phase::Muted);
                    status(app, phase.mode(), note(phase));
                }
            }
            // A redraw may leave the line out for a moment.
            None if missing.get_or_insert_with(Instant::now).elapsed() > Duration::from_secs(2) => {
                return Err(Failed::Lost(call::trouble(&screen).unwrap_or(tr!("Połączenie z Claude zostało przerwane.", "The Claude call was interrupted.")).into()));
            }
            None => {}
        }
        if transcript.is_none() {
            transcript = call::transcript(&config, &id);
        }
        for said in transcript.iter().flat_map(|path| words.read(path)) {
            match said {
                Said::Person(text) => {
                    super::heard::note(&text);
                    status(app, shown.mode(), &format!("Ty: {text}"));
                }
                Said::Claude(text) => status(app, shown.mode(), &format!("Claude: {text}")),
                // The last words of the turn are the answer, those before only accompany the work.
                Said::Written(text) if typed => written = text,
                Said::Written(_) => {}
                Said::TurnEnd => {
                    if std::mem::take(&mut typed) && !written.is_empty() {
                        status(app, shown.mode(), &format!("Claude: {written}"));
                        speak(app, &std::mem::take(&mut written));
                    }
                }
            }
        }
        match input.recv_timeout(Duration::from_millis(120)) {
            Ok(text) => next = Some(text),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    drop(meter);
    hang_up(term);
    Ok(Outcome::Done)
}

/// The microphone goes off with the call, not only when the process is gone.
fn hang_up(term: &Terminal) {
    term.press(b"\x18h");
    std::thread::sleep(Duration::from_millis(400));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dead_process_or_login_screen_must_never_trigger_dictation() {
        assert!(matches!(startup_error("❯ /voice call", true), Some(Failed::Lost(_))));
        assert!(matches!(startup_error("Please run /login", false), Some(Failed::Setup(_))));
        assert!(matches!(startup_error("Microphone access is denied.\n✔ Call · connecting…", false), Some(Failed::Lost(_))));
    }
}
