//! One recognizer serves all holds. Keep inference off the realtime callback
//! and the capture thread. Never queue a backlog of speculative transcripts.
use super::{
    MicOwner, Session, capture_error, capture_error_retryable,
    diarize::{AudioChannel, Embedding},
    model::{TINYASR_EN_MODEL_ID, TINYASR_MODEL_ID, TinyAsrEnModel, TinyAsrModel},
    transcription_flow::CaptureDrain,
    tts::kill_process_tree,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use unicode_segmentation::UnicodeSegmentation;

pub const RATE: u32 = 16_000;
const TINY_START_TIMEOUT: Duration = Duration::from_secs(10);
const TINY_PARTIAL_TIMEOUT: Duration = Duration::from_secs(3);
const TINY_FINAL_MIN_TIMEOUT: Duration = Duration::from_secs(4);
const TINY_FINAL_MAX_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_HINTS: usize = 64;
/// Slightly stronger context biasing in short-command modes (Ekran na żywo / Hej Desk)
/// where vocabulary is focused on commands, installed apps and popular sites; verified on
/// FLEURS/CV/noise to keep normal speech WER unchanged and 0 noise hallucinations.
const COMMAND_HINT_SCORE: f32 = 1.8;
const HINT_CACHE_TTL: Duration = Duration::from_secs(60);

/// Scales recognition timeout with audio length so older CPUs without AVX2
/// finish slower instead of timing out and restarting the helper.
fn tiny_utterance_timeout(sample_count: usize, mode: TinyMode) -> Duration {
    if mode == TinyMode::Partial {
        return TINY_PARTIAL_TIMEOUT;
    }
    let audio_secs = sample_count as f64 / RATE as f64;
    Duration::from_secs_f64((audio_secs * 1.5).clamp(
        TINY_FINAL_MIN_TIMEOUT.as_secs_f64(),
        TINY_FINAL_MAX_TIMEOUT.as_secs_f64(),
    ))
}

const BASE_DESK_HINTS: &[&str] = &[
    "Desk",
    "Hej Desk",
    "commit",
    "branch",
    "worktree",
    "merge",
    "rebase",
    "pull request",
    "push",
    "fetch",
    "stash",
    "diff",
    "checkout",
    "cherry-pick",
    "TypeScript",
    "JavaScript",
    "Rust",
    "Cargo",
    "Tauri",
    "React",
    "Vite",
    "Vitest",
    "pnpm",
    "tmux",
    "Docker",
    "SQL",
    "JSON",
    "MCP",
    "API",
    "CLI",
    "SSH",
    "GitHub",
    "deploy",
    "staging",
    "build",
    "lint",
    "refactor",
];

const BASE_COMMAND_HINTS_PL: &[&str] = &[
    "Hej Desk",
    "otwórz",
    "wejdź w",
    "wejdź na",
    "przejdź do",
    "uruchom",
    "kliknij",
    "naciśnij",
    "przewiń",
    "zjedź",
    "wpisz",
    "zamknij",
    "zaznacz",
    "cofnij",
    "wstecz",
    "ciszej",
    "głośniej",
    "przycisz",
    "ścisz",
    "wycisz",
    "głośność",
    "dźwięk",
    "pokaż numery",
    "ukryj numery",
    "nowa karta",
    "nową kartę",
    "anuluj",
    "wyślij",
    "szukaj",
    "zapisz",
    "dalej",
    "zatwierdź",
    "przeglądarkę",
    "notatnik",
    "ustawienia",
];

const POPULAR_SITE_HINTS_PL: &[&str] = &[
    "Allegro",
    "YouTube",
    "Google",
    "Gmail",
    "Gmaila",
    "Wikipedia",
    "Wikipedię",
];

const BASE_COMMAND_HINTS_EN: &[&str] = &[
    "Hey Desk",
    "open",
    "click",
    "press",
    "scroll",
    "type",
    "close",
    "back",
    "forward",
    "new tab",
    "volume",
    "quieter",
    "louder",
    "mute",
    "show numbers",
    "hide numbers",
    "cancel",
    "stop",
    "send",
    "save",
    "search",
    "Safari",
    "Chrome",
    "Brave",
    "Firefox",
    "Notes",
    "Terminal",
    "Finder",
    "Settings",
    "Mail",
    "Calendar",
    "Calculator",
    "YouTube",
    "Google",
    "Gmail",
    "Wikipedia",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum HintProfile {
    Dictation,
    Commands,
}

fn hint_profile_for_owner(owner: Option<MicOwner>) -> HintProfile {
    match owner {
        Some(MicOwner::Live | MicOwner::Wake) => HintProfile::Commands,
        _ => HintProfile::Dictation,
    }
}

fn hint_score_for_profile(profile: HintProfile) -> f32 {
    match profile {
        HintProfile::Commands => COMMAND_HINT_SCORE,
        HintProfile::Dictation => 0.0,
    }
}

struct HintCache {
    version: u64,
    entry: Option<(&'static str, HintProfile, Vec<String>, Instant)>,
}

impl Default for HintCache {
    fn default() -> Self {
        Self {
            version: 1,
            entry: None,
        }
    }
}

impl HintCache {
    fn version(&self) -> u64 {
        self.version
    }

    fn get(&mut self, lang: &'static str, profile: HintProfile) -> Vec<String> {
        if let Some((cached_lang, cached_profile, cached_hints, at)) = &self.entry
            && *cached_lang == lang
            && *cached_profile == profile
            && at.elapsed() < HINT_CACHE_TTL
        {
            return cached_hints.clone();
        }
        let fresh = match profile {
            HintProfile::Dictation => collect_desk_hints(),
            HintProfile::Commands => collect_command_hints(lang),
        };
        self.entry = Some((lang, profile, fresh.clone(), Instant::now()));
        fresh
    }

    fn clear(&mut self) {
        self.entry = None;
    }

    fn invalidate_user_words(&mut self) {
        self.version = self.version.saturating_add(1);
        self.entry = None;
    }
}

/// Protocol `VoiceSttStatus`: which local STT engine and language pack are configured and working.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SttEngineStatus {
    pub configured: &'static str,
    pub language: &'static str,
    pub active: Option<&'static str>,
    pub helper_available: bool,
    pub disabled: bool,
    pub failures: u8,
    pub reason: Option<&'static str>,
}

/// Minimal recognizer abstraction so the chunked transcription pipeline can be
/// unit-tested with fake audio and no downloaded model.
pub(super) trait Recognizer: Send {
    fn transcribe(&mut self, sample_rate: u32, samples: &[f32]) -> String;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ActiveSttKind {
    Tiny,
}

enum ActiveRecognizer {
    Tiny(TinyRecognizer),
}

impl Recognizer for ActiveRecognizer {
    fn transcribe(&mut self, sample_rate: u32, samples: &[f32]) -> String {
        match self {
            Self::Tiny(engine) => engine.transcribe(sample_rate, samples),
        }
    }
}

#[derive(Deserialize, Debug)]
struct HelperReply {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    id: Option<u64>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TinyMode {
    Partial,
    Final,
    Retry,
}

struct TinyRecognizer {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    replies: mpsc::Receiver<HelperReply>,
    next_id: u64,
    lang: &'static str,
    model_dir: PathBuf,
    hint_profile: HintProfile,
    hint_score: f32,
    hints_version: u64,
}

impl TinyRecognizer {
    fn start(
        helper: &Path,
        model_dir: &Path,
        lang: &'static str,
        profile: HintProfile,
        hints: &[String],
        hint_score: f32,
        hints_version: u64,
        timeout: Duration,
    ) -> Result<Self, String> {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 4))
            .unwrap_or(4);
        let mut command = crate::background::command(helper);
        command
            .arg("--model-dir")
            .arg(model_dir)
            .arg("--lang")
            .arg(lang)
            .arg("--threads")
            .arg(threads.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let mut child = command
            .spawn()
            .map_err(|e| format!("Nie udało się uruchomić pomocnika TinyASR: {e}"))?;
        let output = child
            .stdout
            .take()
            .ok_or_else(|| "Brak kanału wyjściowego pomocnika TinyASR".to_string())?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Brak kanału wejściowego pomocnika TinyASR".to_string())?;
        let (tx, replies) = mpsc::sync_channel(16);
        thread::Builder::new()
            .name("tinyasr-output".into())
            .spawn(move || {
                let mut reader = BufReader::new(output);
                let mut line = Vec::new();
                loop {
                    line.clear();
                    let result = reader.by_ref().take(65_537).read_until(b'\n', &mut line);
                    if !matches!(result, Ok(1..))
                        || line.len() > 65_536
                        || line.last() != Some(&b'\n')
                    {
                        break;
                    }
                    let Ok(reply) = serde_json::from_slice::<HelperReply>(&line) else {
                        break;
                    };
                    if tx.send(reply).is_err() {
                        return;
                    }
                }
            })
            .map_err(|e| e.to_string())?;

        let mut this = Self {
            child: Some(child),
            stdin: Some(stdin),
            replies,
            next_id: 0,
            lang,
            model_dir: model_dir.to_path_buf(),
            hint_profile: profile,
            hint_score,
            hints_version,
        };
        let ready = this
            .replies
            .recv_timeout(timeout)
            .map_err(|_| "Pomocnik TinyASR nie uruchomił się na czas".to_string())?;
        if ready.kind != "ready" {
            return Err(ready
                .message
                .unwrap_or_else(|| format!("Nieoczekiwany start pomocnika TinyASR: {}", ready.kind)));
        }
        if !hints.is_empty() {
            this.send_hints(hints, hint_score, timeout)?;
        }
        Ok(this)
    }

    fn matches(&self, lang: &'static str, model_dir: &Path) -> bool {
        self.lang == lang && self.model_dir == model_dir
    }

    fn needs_hints(&self, profile: HintProfile, score: f32, version: u64) -> bool {
        self.hint_profile != profile
            || (self.hint_score - score).abs() >= 0.01
            || self.hints_version != version
    }

    fn ensure_hints(
        &mut self,
        profile: HintProfile,
        hints: &[String],
        score: f32,
        version: u64,
        timeout: Duration,
    ) -> Result<(), String> {
        if !self.needs_hints(profile, score, version) {
            return Ok(());
        }
        self.send_hints(hints, score, timeout)?;
        self.hint_profile = profile;
        self.hint_score = score;
        self.hints_version = version;
        Ok(())
    }

    fn send_hints(&mut self, hints: &[String], score: f32, timeout: Duration) -> Result<(), String> {
        let joined = hints.join(",");
        let bytes = joined.as_bytes();
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| "Pomocnik TinyASR zakończył pracę".to_string())?;
        let header = if score > 0.0 {
            format!("HINTS {} {:.2}\n", bytes.len(), score)
        } else {
            format!("HINTS {}\n", bytes.len())
        };
        stdin
            .write_all(header.as_bytes())
            .and_then(|_| stdin.write_all(bytes))
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("Nie udało się przekazać słów Deska do TinyASR: {e}"))?;
        let reply = self
            .replies
            .recv_timeout(timeout)
            .map_err(|_| "Pomocnik TinyASR nie potwierdził słów na czas".to_string())?;
        if reply.kind == "ok" {
            Ok(())
        } else {
            Err(reply
                .message
                .unwrap_or_else(|| "Pomocnik TinyASR odrzucił listę słów".to_string()))
        }
    }

    fn recognize_checked(
        &mut self,
        samples: &[f32],
        mode: TinyMode,
        timeout: Duration,
    ) -> Result<String, String> {
        if samples.is_empty() {
            return Ok(String::new());
        }
        self.next_id += 1;
        let id = self.next_id;
        let cmd = match mode {
            TinyMode::Partial => "PARTIAL",
            TinyMode::Final => "UTTERANCE",
            TinyMode::Retry => "RETRY",
        };
        let header = format!("{cmd} {id} {}\n", samples.len());
        let mut payload = Vec::with_capacity(samples.len() * 4);
        for &s in samples {
            payload.extend_from_slice(&s.to_le_bytes());
        }
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| "Pomocnik TinyASR zakończył pracę".to_string())?;
        stdin
            .write_all(header.as_bytes())
            .and_then(|_| stdin.write_all(&payload))
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("Błąd zapisu dźwięku do pomocnika TinyASR: {e}"))?;

        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err("Pomocnik TinyASR nie odpowiedział na czas".into());
            }
            match self.replies.recv_timeout(remaining) {
                Ok(reply) if reply.id == Some(id) => match reply.kind.as_str() {
                    "final" | "partial" => return Ok(reply.text.unwrap_or_default()),
                    "error" => {
                        return Err(reply
                            .message
                            .unwrap_or_else(|| "Błąd rozpoznawania w pomocniku TinyASR".into()));
                    }
                    _ => {}
                },
                Ok(reply) if reply.id.is_none() && reply.kind == "error" => {
                    return Err(reply
                        .message
                        .unwrap_or_else(|| "Błąd pomocnika TinyASR".into()));
                }
                Ok(_) => {}
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    return Err("Pomocnik TinyASR nie odpowiedział na czas".into());
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("Pomocnik TinyASR zakończył pracę".into());
                }
            }
        }
    }
}

impl Recognizer for TinyRecognizer {
    fn transcribe(&mut self, _sample_rate: u32, samples: &[f32]) -> String {
        let timeout = tiny_utterance_timeout(samples.len(), TinyMode::Final);
        self.recognize_checked(samples, TinyMode::Final, timeout)
            .unwrap_or_default()
    }
}

impl Drop for TinyRecognizer {
    fn drop(&mut self) {
        self.stdin.take();
        if let Some(child) = self.child.take() {
            kill_process_tree(child);
        }
    }
}

#[derive(Default)]
struct TinyRuntimeState {
    restarts: u8,
    last_reason: Option<&'static str>,
}

impl TinyRuntimeState {
    fn record_restart(&mut self) {
        self.restarts = self.restarts.saturating_add(1);
        self.last_reason = Some("restarted");
    }

    fn record_unheard(&mut self) {
        self.last_reason = Some("unheard");
    }

    fn record_success(&mut self) {
        self.last_reason = None;
    }
}

#[derive(Clone)]
struct SavedRecording {
    session: Session,
    samples: Vec<f32>,
}

fn is_executable_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.is_absolute()
            && fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        path.is_absolute() && fs::metadata(path).is_ok_and(|m| m.is_file())
    }
}

fn is_regular_executable_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.is_absolute()
            && fs::symlink_metadata(path)
                .is_ok_and(|m| m.file_type().is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        path.is_absolute() && fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_file())
    }
}

fn stt_helper_candidates(
    exe_dir: &Path,
    target_triple: Option<&str>,
    windows: bool,
) -> Vec<PathBuf> {
    let ext = if windows { ".exe" } else { "" };
    let mut candidates = vec![exe_dir.join(format!("desk-stt-helper{ext}"))];
    if let Some(triple) = target_triple.filter(|t| !t.is_empty()) {
        candidates.push(exe_dir.join(format!("desk-stt-helper-{triple}{ext}")));
    }
    candidates
}

fn resolve_stt_helper(
    exe_dir: Option<&Path>,
    target_triple: Option<&str>,
    debug_override: Option<&std::ffi::OsStr>,
    dev_dir: Option<&Path>,
    windows: bool,
) -> Option<PathBuf> {
    if let Some(custom) = debug_override.filter(|v| !v.is_empty()) {
        let path = PathBuf::from(custom);
        if path.is_absolute() && is_executable_file(&path) {
            return Some(path);
        }
    }
    if let Some(dir) = exe_dir
        && let Some(found) = stt_helper_candidates(dir, target_triple, windows)
            .into_iter()
            .find(|p| is_regular_executable_file(p))
    {
        return Some(found);
    }
    if let Some(dir) = dev_dir
        && let Some(found) = stt_helper_candidates(dir, target_triple, windows)
            .into_iter()
            .find(|p| is_regular_executable_file(p))
    {
        return Some(found);
    }
    None
}

/// Locates the bundled `desk-stt-helper` sidecar next to the main executable
/// (Tauri `externalBin` convention). Never searches `PATH` or the support directory.
/// `DESK_STT_BIN` and the source `binaries/` folder are honoured only in debug builds.
pub(crate) fn find_stt_helper() -> Option<PathBuf> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    #[cfg(debug_assertions)]
    let debug_override = std::env::var_os("DESK_STT_BIN");
    #[cfg(not(debug_assertions))]
    let debug_override: Option<std::ffi::OsString> = None;
    #[cfg(debug_assertions)]
    let dev_dir = Some(Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/binaries")));
    #[cfg(not(debug_assertions))]
    let dev_dir: Option<&Path> = None;
    resolve_stt_helper(
        exe_dir.as_deref(),
        option_env!("DESK_TARGET_TRIPLE"),
        debug_override.as_deref(),
        dev_dir,
        cfg!(windows),
    )
}

fn speech_lang_from_setting(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "en" => "en",
        _ => "pl",
    }
}

/// Speech recognition language configured manually by the owner (`"pl"` by default).
/// Independent of UI language and OS locale, and never guessed from audio.
pub(super) fn configured_speech_lang() -> &'static str {
    let layout_path = crate::layout::desk2_path(&crate::env::support_dir());
    let layout = crate::layout::load(&layout_path);
    speech_lang_from_setting(&layout.speech_language)
}

fn active_tiny_target(app: &AppHandle) -> Option<(&'static str, PathBuf, &'static str)> {
    match configured_speech_lang() {
        "en" => app
            .try_state::<TinyAsrEnModel>()
            .filter(|m| m.installed())
            .map(|m| ("en", m.dir().to_path_buf(), TINYASR_EN_MODEL_ID)),
        _ => app
            .try_state::<TinyAsrModel>()
            .filter(|m| m.installed())
            .map(|m| ("pl", m.dir().to_path_buf(), TINYASR_MODEL_ID)),
    }
}

fn collect_desk_hints_with_user_words(
    layout: &crate::layout::Layout,
    user_entries: &[super::user_words::WordEntry],
) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |raw: &str| {
        if out.len() >= MAX_HINTS {
            return;
        }
        let cleaned: String = raw
            .chars()
            .filter(|c| !c.is_control() && *c != ',' && *c != ';')
            .collect();
        let trimmed = cleaned.trim();
        if trimmed.len() < 2 {
            return;
        }
        if !out.iter().any(|existing| existing.eq_ignore_ascii_case(trimmed)) {
            out.push(trimmed.to_string());
        }
    };
    // Priority 1 & 2: User words (manual first, then most recently used learned words)
    for word in super::user_words::collect_user_hint_words(user_entries, MAX_HINTS) {
        push(&word);
    }
    // Priority 3: Active project folder names, agents, and base Desk hints
    for path in layout
        .lanes
        .iter()
        .flatten()
        .chain(&layout.project_order)
        .chain(&layout.extra_folders)
        .chain(&layout.autostart)
    {
        if let Some(name) = Path::new(path).file_name().and_then(|n| n.to_str()) {
            push(name);
        }
    }
    for custom in &layout.agents {
        push(&custom.id);
    }
    for entry in crate::agent_catalog::CATALOG.iter().take(12) {
        push(entry.name);
        push(entry.id);
    }
    for word in BASE_DESK_HINTS {
        push(word);
    }
    out
}

fn collect_desk_hints_from_layout(layout: &crate::layout::Layout) -> Vec<String> {
    collect_desk_hints_with_user_words(layout, &[])
}

fn collect_desk_hints() -> Vec<String> {
    let layout_path = crate::layout::desk2_path(&crate::env::support_dir());
    let layout = crate::layout::load(&layout_path);
    let words_path = super::user_words::default_store_path();
    let user_store = super::user_words::load_store(&words_path);
    collect_desk_hints_with_user_words(&layout, &user_store.entries)
}

fn apply_user_word_replacements(text: String, record_usage: bool) -> String {
    if text.is_empty() {
        return text;
    }
    let path = super::user_words::default_store_path();
    let mut store = super::user_words::load_store(&path);
    if store.entries.is_empty() {
        return text;
    }
    let (replaced, used_ids) = super::user_words::apply_replacements(&text, &store.entries);
    if record_usage && !used_ids.is_empty() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if super::user_words::record_hits(&mut store, &used_ids, now) {
            let _ = super::user_words::save_store(&path, &store);
        }
    }
    replaced
}

fn push_unique_hint(out: &mut Vec<String>, raw: &str) {
    if out.len() >= MAX_HINTS {
        return;
    }
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control() && *c != ',' && *c != ';')
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.len() < 2 {
        return;
    }
    if !out.iter().any(|existing| existing.eq_ignore_ascii_case(trimmed)) {
        out.push(trimmed.to_string());
    }
}

/// Canonical short name + Polish inflected forms (accusative/genitive) for an installed app.
fn inflect_app_name_pl(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    let known: &[&str] = match lower.as_str() {
        "safari" => &["Safari"],
        "brave" | "brave browser" => &["Brave", "Brave'a"],
        "chrome" | "google chrome" => &["Chrome", "Chrome'a"],
        "firefox" => &["Firefox", "Firefoksa"],
        "notes" | "notatki" => &["Notatki"],
        "terminal" => &["Terminal", "Terminala"],
        "calculator" | "kalkulator" => &["Kalkulator"],
        "calendar" | "kalendarz" => &["Kalendarz"],
        "mail" | "poczta" => &["Poczta", "pocztę"],
        "finder" => &["Finder", "Findera"],
        "spotify" => &["Spotify"],
        "slack" => &["Slack", "Slacka"],
        "whatsapp" => &["WhatsApp", "WhatsAppa"],
        "messages" | "wiadomości" => &["Wiadomości"],
        "cursor" => &["Cursor"],
        "discord" => &["Discord", "Discorda"],
        "telegram" => &["Telegram", "Telegrama"],
        "figma" => &["Figma", "Figmę"],
        "notion" => &["Notion"],
        "arc" => &["Arc"],
        "opera" => &["Opera", "Operę"],
        "desk" | "desk 2" | "desk dev" => &["Desk"],
        "system settings" | "ustawienia systemowe" => &["ustawienia"],
        _ => &[],
    };
    if !known.is_empty() {
        return known.iter().map(|s| (*s).to_string()).collect();
    }
    // Generic fallback for other single-word installed apps (skip multi-word utility bundles).
    let base = trimmed
        .strip_suffix(" Browser")
        .or_else(|| trimmed.strip_suffix(" Desktop"))
        .unwrap_or(trimmed);
    if base.contains(' ') || base.chars().count() < 3 || base.chars().count() > 20 {
        return Vec::new();
    }
    let mut forms = vec![base.to_string()];
    let last = base.chars().last();
    match last {
        Some('a' | 'A') => {
            let mut stem = base.to_string();
            stem.pop();
            stem.push('ę');
            forms.push(stem);
        }
        Some('e' | 'E') => forms.push(format!("{base}'a")),
        Some(c) if c.is_ascii_alphabetic() && !matches!(c.to_ascii_lowercase(), 'i' | 'o' | 'u' | 'y') => {
            forms.push(format!("{base}a"));
        }
        _ => {}
    }
    forms
}

/// Priority order for well-known installed applications so they fill the limited 64-phrase
/// TinyASR context graph before obscure system utilities.
const PRIORITY_APPS: &[&str] = &[
    "safari",
    "brave browser",
    "brave",
    "google chrome",
    "chrome",
    "firefox",
    "notes",
    "terminal",
    "calculator",
    "calendar",
    "mail",
    "finder",
    "spotify",
    "slack",
    "whatsapp",
    "messages",
    "cursor",
    "desk 2",
    "desk",
    "discord",
    "telegram",
    "figma",
    "notion",
    "arc",
];

fn installed_app_names() -> Vec<String> {
    #[allow(unused_mut)]
    let mut names = Vec::new();
    #[cfg(target_os = "macos")]
    {
        let mut folders: Vec<PathBuf> = [
            "/Applications",
            "/System/Applications",
            "/System/Applications/Utilities",
            "/System/Cryptexes/App/System/Applications",
        ]
        .map(PathBuf::from)
        .into();
        if let Some(home) = std::env::var_os("HOME") {
            folders.push(Path::new(&home).join("Applications"));
        }
        names.push("Finder".to_string());
        for folder in &folders {
            let Ok(entries) = fs::read_dir(folder) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().is_some_and(|e| e == "app") {
                    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                        names.push(stem.to_string());
                    }
                } else if folder == Path::new("/Applications") && path.is_dir() {
                    if let Ok(sub) = fs::read_dir(&path) {
                        for child in sub.flatten() {
                            let cp = child.path();
                            if cp.extension().is_some_and(|e| e == "app")
                                && let Some(stem) = cp.file_stem().and_then(|s| s.to_str())
                            {
                                names.push(stem.to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        for folder in ["/usr/share/applications", "/usr/local/share/applications"] {
            if let Ok(entries) = fs::read_dir(folder) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.extension().is_some_and(|e| e == "desktop")
                        && let Some(stem) = path.file_stem().and_then(|s| s.to_str())
                    {
                        names.push(stem.to_string());
                    }
                }
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        for key in ["ProgramData", "APPDATA"] {
            if let Some(base) = std::env::var_os(key) {
                let dir = PathBuf::from(base).join(r"Microsoft\Windows\Start Menu\Programs");
                if let Ok(entries) = fs::read_dir(dir) {
                    for entry in entries.flatten() {
                        let path = entry.path();
                        if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("lnk"))
                            && let Some(stem) = path.file_stem().and_then(|s| s.to_str())
                        {
                            names.push(stem.to_string());
                        }
                    }
                }
            }
        }
    }
    names
}

fn collect_command_hints_from_apps(lang: &str, installed_apps: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    if lang == "en" {
        for word in BASE_COMMAND_HINTS_EN {
            push_unique_hint(&mut out, word);
        }
        for app in installed_apps {
            push_unique_hint(&mut out, app);
        }
        return out;
    }

    for word in BASE_COMMAND_HINTS_PL {
        push_unique_hint(&mut out, word);
    }
    for site in POPULAR_SITE_HINTS_PL {
        push_unique_hint(&mut out, site);
    }
    // Add priority installed apps first (with Polish inflections), then remaining installed apps.
    let installed_lower: Vec<String> = installed_apps
        .iter()
        .map(|a| a.trim().to_ascii_lowercase())
        .collect();
    for priority in PRIORITY_APPS {
        if installed_lower.iter().any(|a| a == priority) {
            for form in inflect_app_name_pl(priority) {
                push_unique_hint(&mut out, &form);
            }
        }
    }
    for app in installed_apps {
        if out.len() >= MAX_HINTS {
            break;
        }
        for form in inflect_app_name_pl(app) {
            push_unique_hint(&mut out, &form);
        }
    }
    out
}

fn collect_command_hints(lang: &str) -> Vec<String> {
    let installed = installed_app_names();
    collect_command_hints_from_apps(lang, &installed)
}

fn has_speech_energy(samples: &[f32]) -> bool {
    samples.iter().any(|&s| s.is_finite() && s.abs() > 0.002)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TinyStep {
    Run(TinyMode),
    Restart,
}

/// Runs TinyASR on the same recording with zero silent drops:
/// 1. If the helper crashes or times out (> 2 s), restarts it once and retries the same audio.
/// 2. If the first pass returns empty despite speech, runs a second `RETRY` pass (padded +
///    normalized + boosted Desk hints) on the same audio (restarting once if the helper dies).
/// 3. Never invents or guesses text when speech is still unheard.
fn recognize_tiny_resilient(
    runtime: &Mutex<TinyRuntimeState>,
    initial_mode: TinyMode,
    allow_empty_retry: bool,
    mut exec: impl FnMut(TinyStep) -> Result<String, String>,
) -> Result<String, String> {
    let mut attempt = |mode: TinyMode| -> Result<String, String> {
        match exec(TinyStep::Run(mode)) {
            Ok(raw) => Ok(raw),
            Err(_) => {
                runtime.lock().unwrap().record_restart();
                let _ = exec(TinyStep::Restart)?;
                exec(TinyStep::Run(mode))
            }
        }
    };

    let first = attempt(initial_mode)?;
    let trimmed = first.trim();
    if !trimmed.is_empty() && !silence(trimmed) {
        runtime.lock().unwrap().record_success();
        return Ok(trimmed.to_string());
    }
    if !allow_empty_retry || initial_mode == TinyMode::Retry {
        if allow_empty_retry {
            runtime.lock().unwrap().record_unheard();
        }
        return Ok(String::new());
    }

    let second = attempt(TinyMode::Retry)?;
    let trimmed2 = second.trim();
    if !trimmed2.is_empty() && !silence(trimmed2) {
        runtime.lock().unwrap().record_success();
        return Ok(trimmed2.to_string());
    }
    runtime.lock().unwrap().record_unheard();
    Ok(String::new())
}

fn run_tiny_audio(
    app: &AppHandle,
    tiny: &mut Option<(ActiveSttKind, ActiveRecognizer)>,
    hint_cache: &mut HintCache,
    profile: HintProfile,
    runtime: &Arc<Mutex<TinyRuntimeState>>,
    samples: &[f32],
    initial_mode: TinyMode,
    allow_empty_retry: bool,
) -> Result<String, String> {
    recognize_tiny_resilient(runtime, initial_mode, allow_empty_retry, |step| match step {
        TinyStep::Restart => {
            *tiny = None;
            ensure_tiny_recognizer(app, tiny, hint_cache, profile).map(|_| String::new())
        }
        TinyStep::Run(mode) => {
            let (_, engine) = ensure_tiny_recognizer(app, tiny, hint_cache, profile)?;
            let timeout = tiny_utterance_timeout(samples.len(), mode);
            let res = match engine {
                ActiveRecognizer::Tiny(helper) => {
                    helper.recognize_checked(samples, mode, timeout)
                }
                _ => Err("Nieprawidłowy silnik TinyASR".into()),
            };
            if res.is_err() {
                *tiny = None;
            }
            res
        }
    })
}

/// Lock-free feedback from the STT worker back to `DesktopEchoGate` on the mic capture thread.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum BargeOutcome {
    FalseAlarmNoise,
    FalseAlarmEcho,
    Confirmed,
}

#[derive(Default)]
pub(super) struct BargeFeedback(AtomicU8);

impl BargeFeedback {
    const NONE: u8 = 0;
    const FALSE_ALARM_NOISE: u8 = 1;
    const FALSE_ALARM_ECHO: u8 = 2;
    const CONFIRMED: u8 = 3;

    pub(super) fn report(&self, outcome: BargeOutcome) {
        let code = match outcome {
            BargeOutcome::FalseAlarmNoise => Self::FALSE_ALARM_NOISE,
            BargeOutcome::FalseAlarmEcho => Self::FALSE_ALARM_ECHO,
            BargeOutcome::Confirmed => Self::CONFIRMED,
        };
        self.0.store(code, Ordering::Release);
    }

    pub(super) fn take(&self) -> Option<BargeOutcome> {
        match self.0.swap(Self::NONE, Ordering::AcqRel) {
            Self::FALSE_ALARM_ECHO => Some(BargeOutcome::FalseAlarmEcho),
            Self::FALSE_ALARM_NOISE => Some(BargeOutcome::FalseAlarmNoise),
            Self::CONFIRMED => Some(BargeOutcome::Confirmed),
            _ => None,
        }
    }
}

/// Metadata attached when an utterance started while Desk was speaking on desktop speakers/headphones.
#[derive(Clone)]
pub(super) struct BargeCheck {
    pub alike: f32,
    pub lead_ms: u32,
    pub tentative: bool,
    pub feedback: Arc<BargeFeedback>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BargeVerdict {
    Publish { confirm_barge: bool, by_word: bool },
    ResumeMurmur,
    ResumeEcho,
}

fn evaluate_barge_transcript(
    text: &str,
    alike: f32,
    tentative: bool,
    is_own_echo: bool,
) -> BargeVerdict {
    let trimmed = text.trim();
    if crate::remote_audio_codex::is_interrupt_word(trimmed) {
        return BargeVerdict::Publish {
            confirm_barge: tentative,
            by_word: true,
        };
    }
    if !crate::remote_audio::talk::has_words(trimmed)
        || crate::remote_audio::talk::is_murmur(trimmed)
    {
        return if tentative || alike > 0.0 || crate::remote_audio::talk::is_murmur(trimmed) {
            BargeVerdict::ResumeMurmur
        } else {
            BargeVerdict::Publish {
                confirm_barge: false,
                by_word: false,
            }
        };
    }
    if is_own_echo {
        return BargeVerdict::ResumeEcho;
    }
    BargeVerdict::Publish {
        confirm_barge: tentative,
        by_word: false,
    }
}

struct DictJob {
    app: AppHandle,
    session: Session,
    /// Empty: nothing more was said, and whoever waits for a last sentence learns it.
    samples: Vec<f32>,
    partial: bool,
    /// `Vad::spoken` at a pause or at the end.
    spoken: Option<usize>,
    /// Set when this utterance overlapped Desk's TTS so STT can reject self-echo / "mhm"
    /// or confirm an explicit interruption word ("stop", "czekaj") immediately.
    barge: Option<BargeCheck>,
}

/// What was heard in the last pause. When nothing was said after it, that is the whole sentence: the person who lets
/// the key go does not wait for it to be recognized again.
#[derive(Default)]
struct Pause(Option<(u64, usize, String)>);

impl Pause {
    fn keep(&mut self, session: u64, spoken: usize, text: &str) {
        self.0 = Some((session, spoken, text.to_string()));
    }

    /// The last sentence of this recording, if it is known already.
    fn sentence(&mut self, session: u64, spoken: Option<usize>) -> Option<String> {
        let (of, heard, text) = self.0.take()?;
        (of == session && Some(heard) == spoken).then_some(text)
    }
}

impl DictJob {
    fn recognize(
        &self,
        tiny: &mut Option<(ActiveSttKind, ActiveRecognizer)>,
        hint_cache: &mut HintCache,
        runtime: &Arc<Mutex<TinyRuntimeState>>,
        last_recording: &Arc<Mutex<Option<SavedRecording>>>,
        pause: &mut Pause,
    ) {
        if self.stale() {
            return;
        }
        // Somebody waits for the last sentence, also when there is none.
        let awaited = awaits_empty_final(self.partial, self.session.owner);
        let known = if self.samples.is_empty() {
            Some(String::new())
        } else if self.partial {
            None
        } else {
            pause.sentence(self.session.id, self.spoken)
        };
        let text = match known {
            Some(text) => text,
            None => {
                let speech = !self.samples.is_empty() && has_speech_energy(&self.samples);
                // A pause-cached Live utterance (`partial && spoken.is_some()`) may become the
                // final command on key-up, so run full beam search with command hints instead of
                // greedy `TinyMode::Partial` (which ignores hints).
                let pause_final = self.partial && self.spoken.is_some();
                let mode = if self.partial && !pause_final {
                    TinyMode::Partial
                } else {
                    TinyMode::Final
                };
                let allow_retry = !self.partial && speech;
                let profile = hint_profile_for_owner(self.session.owner);
                let recognized = match run_tiny_audio(
                    &self.app,
                    tiny,
                    hint_cache,
                    profile,
                    runtime,
                    &self.samples,
                    mode,
                    allow_retry,
                ) {
                    Ok(t) => apply_user_word_replacements(t, !self.partial),
                    Err(e) => {
                        if !self.partial && speech {
                            *last_recording.lock().unwrap() = Some(SavedRecording {
                                session: self.session.clone(),
                                samples: self.samples.clone(),
                            });
                            capture_error_retryable(&self.app, &self.session, e, true);
                        } else {
                            capture_error(&self.app, &self.session, e);
                        }
                        return;
                    }
                };
                if self.stale() {
                    return;
                }
                if let Some(barge) = &self.barge {
                    if self.partial {
                        if barge.tentative
                            && crate::remote_audio_codex::is_interrupt_word(&recognized)
                        {
                            self.app.state::<super::tts::Tts>().stop();
                            super::barge_in(&self.app, &self.session, barge.lead_ms, true);
                            barge.feedback.report(BargeOutcome::Confirmed);
                        }
                    } else {
                        let tts = self.app.state::<super::tts::Tts>();
                        let own_echo = tts.is_own_echo(&recognized, barge.alike);
                        match evaluate_barge_transcript(
                            &recognized,
                            barge.alike,
                            barge.tentative,
                            own_echo,
                        ) {
                            BargeVerdict::ResumeMurmur => {
                                if barge.tentative {
                                    tts.hush(false);
                                    barge.feedback.report(BargeOutcome::FalseAlarmNoise);
                                }
                                return;
                            }
                            BargeVerdict::ResumeEcho => {
                                if barge.tentative {
                                    tts.hush(false);
                                }
                                barge.feedback.report(BargeOutcome::FalseAlarmEcho);
                                return;
                            }
                            BargeVerdict::Publish {
                                confirm_barge,
                                by_word,
                            } => {
                                if confirm_barge {
                                    tts.stop();
                                    super::barge_in(
                                        &self.app,
                                        &self.session,
                                        barge.lead_ms,
                                        by_word,
                                    );
                                    barge.feedback.report(BargeOutcome::Confirmed);
                                }
                            }
                        }
                    }
                }
                if !self.partial && !recognized.is_empty() {
                    *last_recording.lock().unwrap() = None;
                }
                if !self.partial && recognized.is_empty() && speech {
                    *last_recording.lock().unwrap() = Some(SavedRecording {
                        session: self.session.clone(),
                        samples: self.samples.clone(),
                    });
                    capture_error_retryable(
                        &self.app,
                        &self.session,
                        tr!("Nie dosłyszałem", "Couldn't hear that").into(),
                        true,
                    );
                }
                // Kept also when the key was let go meanwhile: the last sentence comes next.
                // Never cache an empty pause or a barge-in utterance so the final pass runs
                // RETRY and barge-in verification cleanly.
                if self.barge.is_none()
                    && let (true, Some(spoken)) = (self.partial, self.spoken)
                    && !recognized.is_empty()
                {
                    pause.keep(self.session.id, spoken, &recognized);
                }
                recognized
            }
        };
        if self.stale() || (text.is_empty() && !awaited) {
            return;
        }
        let ms = self.samples.len() as u64 * 1000 / RATE as u64;
        // `spoken` comes with a sentence that is not partial only when the recording is over.
        let last = !self.partial && (self.samples.is_empty() || self.spoken.is_some());
        publish_session(&self.app, &self.session, &text, self.partial, ms, last);
        if !self.partial && !matches!(self.session.owner, Some(MicOwner::Chat | MicOwner::Hold | MicOwner::Narration)) {
            for command in text.split_sentence_bounds().filter_map(agent_text) {
                super::transcription::on_agent_command(&self.app, command);
            }
        }
    }

    fn stale(&self) -> bool {
        self.session.stale(self.partial)
            || self.app.state::<crate::lock::Lock>().is_locked()
    }
}

pub(super) struct TranscriptJob {
    pub app: AppHandle,
    pub session_id: String,
    pub epoch: u64,
    pub drain: Arc<CaptureDrain>,
    pub channel: AudioChannel,
    pub start_ms: u64,
    pub end_ms: u64,
    pub samples: Vec<f32>,
    pub embedding: Option<Embedding>,
    pub partial: bool,
}

enum Job {
    /// The model is read into memory and primed with the right hint profile before speech starts.
    Warm(AppHandle, HintProfile),
    /// User changed speech language or speech model settings.
    Reload,
    /// User updated "Moje słowa" — refreshes TinyASR hints on next utterance without restarting helper.
    RefreshHints,
    /// Terminate the helper cleanly before Desk exits (releases `.exe` lock on Windows updates).
    Shutdown(mpsc::SyncSender<()>),
    /// Re-run the last unheard recording through TinyASR without losing audio.
    RetryLast {
        app: AppHandle,
        recording: SavedRecording,
    },
    Dictation(DictJob),
    Transcript(TranscriptJob),
    /// Synchronous one-shot recognition for live remote phone audio streams.
    Raw {
        app: AppHandle,
        samples: Vec<f32>,
        partial: bool,
        reply: mpsc::SyncSender<Result<String, String>>,
    },
}

pub struct Stt {
    queue: mpsc::SyncSender<Job>,
    partial_pending: Arc<AtomicBool>,
    transcript_partial_pending: Arc<AtomicBool>,
    runtime: Arc<Mutex<TinyRuntimeState>>,
    last_recording: Arc<Mutex<Option<SavedRecording>>>,
}

impl Stt {
    pub fn new() -> Self {
        let (queue, rx) = mpsc::sync_channel::<Job>(12);
        let pending = Arc::new(AtomicBool::new(false));
        let tr_pending = Arc::new(AtomicBool::new(false));
        let runtime = Arc::new(Mutex::new(TinyRuntimeState::default()));
        let last_recording = Arc::new(Mutex::new(None));
        let partial_pending = pending.clone();
        let transcript_partial_pending = tr_pending.clone();
        let worker_runtime = runtime.clone();
        let worker_last = last_recording.clone();
        thread::Builder::new()
            .name("voice-stt".into())
            .spawn(move || {
                let mut tiny: Option<(ActiveSttKind, ActiveRecognizer)> = None;
                let mut hint_cache = HintCache::default();
                let mut pause = Pause::default();
                for job in rx {
                    match job {
                        // What goes wrong is told with the first sentence.
                        Job::Warm(app, profile) => {
                            if tiny_ready_to_run(&app) {
                                drop(ensure_tiny_recognizer(&app, &mut tiny, &mut hint_cache, profile));
                            }
                        }
                        Job::Reload => {
                            // Restart on next job so a language switch (PL <-> EN) takes effect cleanly.
                            tiny = None;
                            hint_cache.clear();
                        }
                        Job::RefreshHints => {
                            // Keep helper warm; bumped version triggers `HINTS` refresh on next job.
                            hint_cache.invalidate_user_words();
                        }
                        Job::Shutdown(done) => {
                            tiny = None;
                            let _ = done.send(());
                        }
                        Job::RetryLast { app, recording } => {
                            if app.state::<crate::lock::Lock>().is_locked() {
                                continue;
                            }
                            let profile = hint_profile_for_owner(recording.session.owner);
                            let res = run_tiny_audio(
                                &app,
                                &mut tiny,
                                &mut hint_cache,
                                profile,
                                &worker_runtime,
                                &recording.samples,
                                TinyMode::Retry,
                                true,
                            );
                            match res {
                                Ok(text) if !text.is_empty() => {
                                    let text = apply_user_word_replacements(text, true);
                                    *worker_last.lock().unwrap() = None;
                                    let ms = recording.samples.len() as u64 * 1000 / RATE as u64;
                                    publish(
                                        &app,
                                        &text,
                                        false,
                                        ms,
                                        Some(recording.session.id),
                                        recording.session.owner,
                                        recording.session.hold_id,
                                        true,
                                    );
                                }
                                Ok(_) => {
                                    *worker_last.lock().unwrap() = Some(recording.clone());
                                    capture_error_retryable(
                                        &app,
                                        &recording.session,
                                        tr!("Nie dosłyszałem", "Couldn't hear that").into(),
                                        true,
                                    );
                                }
                                Err(e) => {
                                    *worker_last.lock().unwrap() = Some(recording.clone());
                                    capture_error_retryable(&app, &recording.session, e, true);
                                }
                            }
                        }
                        Job::Dictation(job) => {
                            job.recognize(&mut tiny, &mut hint_cache, &worker_runtime, &worker_last, &mut pause);
                            if job.partial && job.spoken.is_none() {
                                pending.store(false, Ordering::Release);
                            }
                        }
                        Job::Transcript(job) => {
                            // Long transcriptions are sliced on silence by `Vad` in transcription.rs
                            // with timestamps and speaker embeddings preserved; each slice runs on TinyASR.
                            let mut recognized = None;
                            let locked = job.app.state::<crate::lock::Lock>().is_locked();
                            if !locked
                                && !super::transcription::is_cancelled(&job.app, &job.session_id)
                            {
                                let mode = if job.partial {
                                    TinyMode::Partial
                                } else {
                                    TinyMode::Final
                                };
                                let allow_retry = !job.partial && has_speech_energy(&job.samples);
                                match run_tiny_audio(
                                    &job.app,
                                    &mut tiny,
                                    &mut hint_cache,
                                    HintProfile::Dictation,
                                    &worker_runtime,
                                    &job.samples,
                                    mode,
                                    allow_retry,
                                ) {
                                    Ok(text)
                                        if !text.is_empty()
                                            && !job.app.state::<crate::lock::Lock>().is_locked()
                                            && !super::transcription::is_cancelled(
                                                &job.app,
                                                &job.session_id,
                                            ) =>
                                    {
                                        recognized = Some(apply_user_word_replacements(text, !job.partial));
                                    }
                                    Ok(_) => {}
                                    Err(e) => super::transcription::report_error(&job.app, &e),
                                }
                            }
                            // Always report completion so stop-flush waiters can never deadlock.
                            super::transcription::finish_stt_job(
                                &job.app,
                                &job.session_id,
                                job.epoch,
                                job.channel,
                                job.start_ms,
                                job.end_ms,
                                recognized,
                                job.embedding,
                                job.partial,
                            );
                            if !job.partial {
                                job.drain.complete();
                            }
                            if job.partial {
                                tr_pending.store(false, Ordering::Release);
                            }
                        }
                        Job::Raw { app, samples, partial, reply } => {
                            let res = if app.state::<crate::lock::Lock>().is_locked() {
                                Err("Desk jest zablokowany".into())
                            } else {
                                // The same care as for dictation: no hum, a quiet voice made louder, a rest after the last word.
                                let audio = if partial {
                                    super::mic::prepare_stt_audio(&samples, RATE)
                                } else {
                                    super::mic::with_rest(super::mic::prepare_stt_audio(&samples, RATE))
                                };
                                let mode = if partial { TinyMode::Partial } else { TinyMode::Final };
                                let allow_retry = !partial && has_speech_energy(&samples);
                                run_tiny_audio(
                                    &app,
                                    &mut tiny,
                                    &mut hint_cache,
                                    HintProfile::Dictation,
                                    &worker_runtime,
                                    &audio,
                                    mode,
                                    allow_retry,
                                )
                                .map(|t| apply_user_word_replacements(t, !partial))
                            };
                            let _ = reply.send(res);
                        }
                    }
                }
            })
            .expect("voice-stt thread");
        Self {
            queue,
            partial_pending,
            transcript_partial_pending,
            runtime,
            last_recording,
        }
    }

    /// Nothing happens when the model is in memory already.
    pub(crate) fn warm(&self, app: &AppHandle) {
        let _ = self.queue.try_send(Job::Warm(app.clone(), HintProfile::Dictation));
    }

    /// Warms up the helper and preloads the hint profile for `owner` before speech begins.
    pub(crate) fn warm_for(&self, app: &AppHandle, owner: Option<MicOwner>) {
        let _ = self
            .queue
            .try_send(Job::Warm(app.clone(), hint_profile_for_owner(owner)));
    }

    /// Restarts the helper on next utterance (for example after changing speech language).
    pub(crate) fn on_setting_changed(&self) {
        let _ = self.queue.try_send(Job::Reload);
    }

    /// Invalidates cached dictation hints without restarting the TinyASR helper.
    pub(crate) fn refresh_hints(&self) {
        let _ = self.queue.try_send(Job::RefreshHints);
    }

    /// Stops the sidecar process cleanly before Desk exits (critical on Windows before updater runs).
    pub(crate) fn shutdown(&self) {
        let (tx, rx) = mpsc::sync_channel(1);
        if self.queue.try_send(Job::Shutdown(tx)).is_ok() {
            let _ = rx.recv_timeout(Duration::from_millis(600));
        }
    }

    pub(crate) fn clear_last_recording(&self) {
        *self.last_recording.lock().unwrap() = None;
    }

    pub(crate) fn retry_last(&self, app: &AppHandle) -> Result<(), String> {
        app.state::<crate::lock::Lock>().require_unlocked()?;
        let recording = self
            .last_recording
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| tr!("Brak nagrania do ponowienia", "No recording to retry").to_string())?;
        self.queue
            .try_send(Job::RetryLast {
                app: app.clone(),
                recording,
            })
            .map_err(|e| match e {
                mpsc::TrySendError::Full(_) => "Kolejka rozpoznawania mowy jest pełna".to_string(),
                mpsc::TrySendError::Disconnected(_) => {
                    "Rozpoznawanie mowy zakończyło pracę".to_string()
                }
            })
    }

    /// Plain-language reason why local speech recognition cannot start yet.
    pub(crate) fn readiness_error(app: &AppHandle) -> String {
        if find_stt_helper().is_none() {
            return tr!(
                "Brak programu pomocniczego desk-stt-helper w tej paczce Deska.",
                "The desk-stt-helper binary is missing from this Desk build."
            )
            .into();
        }
        let lang = configured_speech_lang();
        let pct = if lang == "en" {
            app.try_state::<TinyAsrEnModel>()
                .and_then(|m| m.downloading_percent())
        } else {
            app.try_state::<TinyAsrModel>()
                .and_then(|m| m.downloading_percent())
        };
        if let Some(pct) = pct {
            return tr!(
                "Pobieram nowy model mowy TinyASR (34 MB, {pct}%)… Za chwilę dyktowanie będzie gotowe.",
                "Downloading the new TinyASR speech model (34 MB, {pct}%)… Dictation will be ready shortly."
            )
            .replace("{pct}", &pct.to_string());
        }
        let last_err = if lang == "en" {
            app.try_state::<TinyAsrEnModel>().and_then(|m| m.last_error())
        } else {
            app.try_state::<TinyAsrModel>().and_then(|m| m.last_error())
        };
        if last_err.is_some() {
            return tr!(
                "Brak internetu — nie można jeszcze pobrać nowego modelu mowy TinyASR (34 MB). Połącz się z siecią, aby włączyć lokalne dyktowanie.",
                "No internet connection — cannot download the new TinyASR speech model (34 MB) yet. Connect to the internet to enable local dictation."
            )
            .into();
        }
        tr!(
            "Najpierw pobierz model mowy TinyASR (34 MB) w ustawieniach Głosu.",
            "Download the TinyASR speech model (34 MB) in Voice settings first."
        )
        .into()
    }

    /// Reports which local TinyASR language pack is configured and active.
    pub(crate) fn status(&self, app: &AppHandle) -> SttEngineStatus {
        let helper_available = find_stt_helper().is_some();
        let language = configured_speech_lang();
        let target = active_tiny_target(app);
        let downloading = if language == "en" {
            app.try_state::<TinyAsrEnModel>()
                .and_then(|m| m.downloading_percent())
                .is_some()
        } else {
            app.try_state::<TinyAsrModel>()
                .and_then(|m| m.downloading_percent())
                .is_some()
        };
        let download_failed = if language == "en" {
            app.try_state::<TinyAsrEnModel>()
                .and_then(|m| m.last_error())
                .is_some()
        } else {
            app.try_state::<TinyAsrModel>()
                .and_then(|m| m.last_error())
                .is_some()
        };
        let rt = self.runtime.lock().unwrap();
        let (active, reason) = if !helper_available {
            (None, Some("helper_missing"))
        } else if let Some((_, _, model_id)) = target {
            (Some(model_id), rt.last_reason)
        } else if downloading {
            (None, Some("downloading"))
        } else if download_failed {
            (None, Some("offline"))
        } else {
            (None, Some("model_missing"))
        };
        SttEngineStatus {
            configured: TINYASR_MODEL_ID,
            language,
            active,
            helper_available,
            disabled: false,
            failures: rt.restarts,
            reason,
        }
    }

    /// True when TinyASR (PL or EN) and the `desk-stt-helper` sidecar are installed.
    pub(crate) fn has_local_model(app: &AppHandle) -> bool {
        tiny_ready_to_run(app)
    }

    /// Runs local STT on 16 kHz mono `f32` PCM on the shared recognizer thread (reusing warm weights).
    pub(crate) fn transcribe_pcm(&self, app: &AppHandle, samples: Vec<f32>) -> Result<String, String> {
        if samples.is_empty() {
            return Ok(String::new());
        }
        let (tx, rx) = mpsc::sync_channel(1);
        self.queue
            .try_send(Job::Raw { app: app.clone(), samples, partial: false, reply: tx })
            .map_err(|e| match e {
                mpsc::TrySendError::Full(_) => "Kolejka rozpoznawania mowy jest pełna".to_string(),
                mpsc::TrySendError::Disconnected(_) => "Rozpoznawanie mowy zakończyło pracę".to_string(),
            })?;
        rx.recv_timeout(std::time::Duration::from_secs(30))
            .map_err(|_| "Przekroczono czas rozpoznawania mowy".to_string())?
    }

    /// Runs a fast non-retry TinyASR partial pass for live streaming dictation from a paired phone.
    pub(crate) fn transcribe_pcm_partial(&self, app: &AppHandle, samples: Vec<f32>) -> Result<String, String> {
        if samples.is_empty() {
            return Ok(String::new());
        }
        let (tx, rx) = mpsc::sync_channel(1);
        self.queue
            .try_send(Job::Raw { app: app.clone(), samples, partial: true, reply: tx })
            .map_err(|_| String::new())?;
        rx.recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| String::new())?
    }

    /// `spoken`: only at a pause and at the end, see `Pause`.
    pub(super) fn submit(
        &self,
        app: &AppHandle,
        session: &Session,
        samples: Vec<f32>,
        partial: bool,
        spoken: Option<usize>,
    ) -> Result<(), String> {
        self.submit_with_barge(app, session, samples, partial, spoken, None)
    }

    pub(super) fn submit_with_barge(
        &self,
        app: &AppHandle,
        session: &Session,
        samples: Vec<f32>,
        partial: bool,
        spoken: Option<usize>,
        barge: Option<BargeCheck>,
    ) -> Result<(), String> {
        // A pause comes once, so it waits its turn behind the words being shown.
        let passing = partial && spoken.is_none();
        if passing && self.partial_pending.swap(true, Ordering::AcqRel) {
            return Ok(());
        }
        let job = Job::Dictation(DictJob {
            app: app.clone(),
            session: session.clone(),
            samples,
            partial,
            spoken,
            barge,
        });
        if let Err(e) = self.queue.try_send(job) {
            if passing {
                self.partial_pending.store(false, Ordering::Release);
            }
            return match e {
                mpsc::TrySendError::Full(_) if partial => Ok(()),
                mpsc::TrySendError::Full(_) => Err("Kolejka rozpoznawania mowy jest pełna".into()),
                mpsc::TrySendError::Disconnected(_) => {
                    Err("Rozpoznawanie mowy zakończyło pracę".into())
                }
            };
        }
        Ok(())
    }

    pub(super) fn submit_transcript(&self, job: TranscriptJob) -> Result<(), String> {
        let partial = job.partial;
        if partial && self.transcript_partial_pending.swap(true, Ordering::AcqRel) {
            return Ok(());
        }
        // A stopped recognizer must never pin the capture thread/device open.
        // Overload is counted and surfaced, not blocked on the microphone thread.
        let result = self.queue.try_send(Job::Transcript(job));
        if let Err(e) = result {
            if partial {
                self.transcript_partial_pending
                    .store(false, Ordering::Release);
            }
            return match e {
                mpsc::TrySendError::Full(_) if partial => Ok(()),
                mpsc::TrySendError::Full(_) => Err("Kolejka rozpoznawania mowy jest pełna".into()),
                mpsc::TrySendError::Disconnected(_) => {
                    Err("Rozpoznawanie mowy zakończyło pracę".into())
                }
            };
        }
        Ok(())
    }
}

#[tauri::command]
pub fn voice_retry_last(app: AppHandle) -> Result<(), String> {
    app.state::<Stt>().retry_last(&app)
}

fn tiny_ready_to_run(app: &AppHandle) -> bool {
    active_tiny_target(app).is_some() && find_stt_helper().is_some()
}

fn ensure_tiny_recognizer<'a>(
    app: &AppHandle,
    current: &'a mut Option<(ActiveSttKind, ActiveRecognizer)>,
    hint_cache: &mut HintCache,
    profile: HintProfile,
) -> Result<&'a mut (ActiveSttKind, ActiveRecognizer), String> {
    let (lang, model_dir, _) =
        active_tiny_target(app).ok_or_else(|| Stt::readiness_error(app))?;
    let score = hint_score_for_profile(profile);
    let version = hint_cache.version();
    let matches_current = matches!(
        current.as_ref(),
        Some((ActiveSttKind::Tiny, ActiveRecognizer::Tiny(helper))) if helper.matches(lang, &model_dir)
    );
    if !matches_current {
        let ready = if lang == "en" {
            app.try_state::<TinyAsrEnModel>().is_some_and(|m| m.ready())
        } else {
            app.try_state::<TinyAsrModel>().is_some_and(|m| m.ready())
        };
        if !ready {
            return Err(Stt::readiness_error(app));
        }
        let helper = find_stt_helper().ok_or_else(|| Stt::readiness_error(app))?;
        let hints = hint_cache.get(lang, profile);
        let engine = TinyRecognizer::start(
            &helper,
            &model_dir,
            lang,
            profile,
            &hints,
            score,
            version,
            TINY_START_TIMEOUT,
        )?;
        *current = Some((ActiveSttKind::Tiny, ActiveRecognizer::Tiny(engine)));
    } else {
        let needs_update = matches!(
            current.as_ref(),
            Some((_, ActiveRecognizer::Tiny(helper))) if helper.needs_hints(profile, score, version)
        );
        if needs_update {
            let hints = hint_cache.get(lang, profile);
            let update_res = match current.as_mut() {
                Some((_, ActiveRecognizer::Tiny(helper))) => {
                    helper.ensure_hints(profile, &hints, score, version, TINY_PARTIAL_TIMEOUT)
                }
                _ => Ok(()),
            };
            if let Err(err) = update_res {
                *current = None;
                return Err(err);
            }
        }
    }
    Ok(current.as_mut().unwrap())
}

/// protocol `VoicePartialEvent`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Partial<'a> {
    text: &'a str,
    language: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    capture_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    owner: Option<MicOwner>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hold_id: Option<u64>,
}

/// protocol `VoiceFinalEvent`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Final<'a> {
    text: &'a str,
    language: Option<&'a str>,
    duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    capture_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    owner: Option<MicOwner>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hold_id: Option<u64>,
    /// Nothing more comes of this recording.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    last: bool,
}

/// `voice://agent` payload, see `VoiceEvents` in the protocol.
#[derive(Clone, Serialize)]
struct Transcript<'a> {
    text: &'a str,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentCommand<'a> {
    text: &'a str,
    owner: Option<MicOwner>,
    capture_id: Option<u64>,
}

fn publish_session<R: tauri::Runtime>(app: &AppHandle<R>, session: &Session, text: &str, partial: bool, ms: u64, last: bool) {
    if session.stale(partial) { return; }
    if let Some(wake) = &session.wake {
        if !partial {
            match wake.lock().unwrap().accept_outcome(text, session.started.elapsed()) {
                super::wake::WakeOutcome::Armed => {
                    let _ = app.emit_to("main", "voice://wake", serde_json::json!({
                        "owner": session.owner,
                        "captureId": session.id,
                    }));
                }
                super::wake::WakeOutcome::Command(command)
                    if super::transcription::parse_voice_command(&command).is_none() =>
                {
                    let _ = app.emit_to("main", "voice://agent", AgentCommand {
                        text: &command, owner: session.owner, capture_id: Some(session.id),
                    });
                }
                _ => {}
            }
        }
        // Ambient transcripts never enter the webview or a remote agent conversation.
        return;
    }
    publish(app, text, partial, ms, Some(session.id), session.owner, session.hold_id, last);
}

#[allow(clippy::too_many_arguments)]
fn publish<R: tauri::Runtime>(
    app: &AppHandle<R>,
    text: &str,
    partial: bool,
    duration_ms: u64,
    capture_id: Option<u64>,
    owner: Option<MicOwner>,
    hold_id: Option<u64>,
    last: bool,
) {
    let language = None;
    if partial {
        crate::freefall::emit_ui(
            app,
            "voice://partial",
            Partial {
                text,
                language,
                capture_id,
                owner,
                hold_id,
            },
        );
        return;
    }
    crate::freefall::emit_ui(
        app,
        "voice://final",
        Final {
            text,
            language,
            duration_ms,
            capture_id,
            owner,
            hold_id,
            last,
        },
    );
    // The main webview owns agent selection and permissions. Only this
    // separate event is an agent request. A transcript alone is dictation.
    // A single VAD segment may contain several unrelated sentences.
    // Pure dictation (chat mic or global Fn / ⌥⇧D hold) NEVER triggers wake/agent commands
    // or voice replies — it only transcribes text for the user.
    if matches!(owner, Some(super::MicOwner::Chat | super::MicOwner::Hold | super::MicOwner::Narration)) {
        return;
    }
    for text in text.split_sentence_bounds().filter_map(agent_text) {
        if super::transcription::parse_voice_command(text).is_some() {
            // Transcription control commands are handled by the dictation worker.
            continue;
        }
        if let Some(guardian) = app.try_state::<crate::guardian::AppGuardian>()
            && guardian.0.submit_voice_command(text)
        {
            // Exactly one consumer: never submit the same spoken command twice.
            continue;
        }
        let _ = app.emit_to("main", "voice://agent", Transcript { text });
    }
}

pub(crate) fn agent_text(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    // Optional "hej" / "hey" greeting before "desk" ("Hej desk, transkrypcja", "Hej, desk, ...").
    let after_greeting = if let Some((greet, rest)) = trimmed.split_at_checked(3)
        && (greet.eq_ignore_ascii_case("hej") || greet.eq_ignore_ascii_case("hey"))
        && let Some(after) = rest.strip_prefix([',', ' ', '\t'])
    {
        after.trim_start()
    } else {
        trimmed
    };
    let (wake, rest) = after_greeting.split_at_checked(4)?;
    if !wake.eq_ignore_ascii_case("desk") {
        return None;
    }
    let command = rest.strip_prefix([',', ' '])?.trim();
    command
        .chars()
        .any(char::is_alphanumeric)
        .then_some(command)
}

pub(crate) fn silence(text: &str) -> bool {
    text.trim_matches(|c: char| !c.is_alphanumeric()).is_empty()
}

/// True when the consumer waits for an empty final after release/silence so its
/// listening bar closes immediately when nothing was spoken.
fn awaits_empty_final(partial: bool, owner: Option<MicOwner>) -> bool {
    !partial && matches!(owner, Some(MicOwner::Live | MicOwner::Hold))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wake_publishes_only_addressed_current_commands_never_ambient_transcripts() {
        use tauri::{Listener, WebviewUrl, WebviewWindowBuilder};
        let app = tauri::test::mock_builder().build(crate::context()).unwrap();
        let (tx, rx) = mpsc::channel();
        for label in ["main", "preview"] {
            let window = WebviewWindowBuilder::new(&app, label, WebviewUrl::default()).build().unwrap();
            for name in ["voice://partial", "voice://final", "voice://agent"] {
                let tx = tx.clone();
                window.listen(name, move |event| {
                    tx.send((label, name, serde_json::from_str::<serde_json::Value>(event.payload()).unwrap())).unwrap();
                });
            }
        }
        let mut controls = super::super::Controls::default();
        let (_, session) = controls.begin_with_wake(false, Some(MicOwner::Wake), Some("hej desk".into()));
        publish_session(app.handle(), &session, "Prywatna rozmowa", false, 1500, false);
        publish_session(app.handle(), &session, "Hej desk, otwórz konta", true, 1500, false);
        publish_session(app.handle(), &session, "Hej desk, otwórz konta", false, 1500, false);
        controls.stop_session(false);
        publish_session(app.handle(), &session, "Hej desk, zablokuj", false, 1500, false);
        assert_eq!(rx.try_iter().collect::<Vec<_>>(), vec![("main", "voice://agent", serde_json::json!({
            "text": "otwórz konta", "owner": "wake", "captureId": session.id,
        }))]);
    }

    #[test]
    fn only_addressed_finals_reach_the_agent_and_only_in_main() {
        use tauri::{Listener, WebviewUrl, WebviewWindowBuilder};
        let app = tauri::test::mock_builder().build(crate::context()).unwrap();
        let (tx, rx) = mpsc::channel();
        for label in ["main", "preview"] {
            let window = WebviewWindowBuilder::new(&app, label, WebviewUrl::default())
                .build()
                .unwrap();
            for name in ["voice://partial", "voice://final", "voice://agent"] {
                let tx = tx.clone();
                window.listen(name, move |event| {
                    let payload: serde_json::Value = serde_json::from_str(event.payload()).unwrap();
                    tx.send((label, name, payload["text"].as_str().unwrap().to_string()))
                        .unwrap();
                });
            }
        }
        let raw = "Dzień dobry. Desk, otwórz Łódź! To jest prywatne.";
        publish(app.handle(), "Desk, otwórz", true, 0, None, None, None, false);
        publish(app.handle(), "Zamknij okno.", false, 0, None, None, None, false);
        publish(app.handle(), raw, false, 0, None, None, None, false);
        assert_eq!(
            rx.try_iter().collect::<Vec<_>>(),
            [
                ("main", "voice://partial", "Desk, otwórz".into()),
                ("main", "voice://final", "Zamknij okno.".into()),
                ("main", "voice://final", raw.into()),
                ("main", "voice://agent", "otwórz Łódź!".into()),
            ]
        );
    }

    #[test]
    fn only_sentences_addressed_to_desk_are_agent_requests() {
        for (utterance, command) in [
            (
                "Desk, napisz nowego maila do Ani.",
                "napisz nowego maila do Ani.",
            ),
            ("  DESK  otwórz Łódź! ", "otwórz Łódź!"),
            ("dEsK,przewiń w dół", "przewiń w dół"),
            ("Hej desk, wyślij", "wyślij"),
            ("Hej, desk, pokaż limity konta", "pokaż limity konta"),
            ("  HEJ   DESK  status ", "status"),
            ("hej desk, transkrypcja", "transkrypcja"),
            ("HEY DESK koniec transkrypcji", "koniec transkrypcji"),
        ] {
            assert_eq!(agent_text(utterance), Some(command));
        }
        for utterance in [
            "",
            "desk",
            "Desk, ...",
            "Desk   ",
            "deskowanie szalunku",
            "Desktop, otwórz",
            "Hej desk",
            "Hej desk: wyślij",
            "Hej desku, wyślij",
            "Hejko, desk, wyślij",
            "hejdesk, wyślij",
            "napisz nowego maila do Ani",
            "Powiedz Desk, usuń plik",
            "Desk: wyślij",
            "Desk! kliknij",
            "Desku, wyślij",
            "Żółw",
            "a🦀",
        ] {
            assert_eq!(agent_text(utterance), None, "{utterance}");
        }
    }

    /// The frontend (VoicePartialEvent, VoiceFinalEvent) reads these keys.
    #[test]
    fn transcript_payloads_use_the_field_names_the_frontend_reads() {
        let partial = serde_json::to_value(Partial {
            text: "a",
            language: None,
            capture_id: None,
            owner: None,
            hold_id: None,
        })
        .unwrap();
        assert_eq!(
            partial,
            serde_json::json!({ "text": "a", "language": null })
        );
        let last = serde_json::to_value(Final {
            text: "a",
            language: None,
            duration_ms: 1500,
            capture_id: None,
            owner: None,
            hold_id: None,
            last: false,
        })
        .unwrap();
        assert_eq!(
            last,
            serde_json::json!({ "text": "a", "language": null, "durationMs": 1500 })
        );
    }

    #[test]
    fn transcript_payloads_include_capture_owner_and_hold_id_when_present() {
        let partial = serde_json::to_value(Partial {
            text: "a",
            language: None,
            capture_id: Some(7),
            owner: Some(MicOwner::Live),
            hold_id: None,
        })
        .unwrap();
        assert_eq!(
            partial,
            serde_json::json!({ "text": "a", "language": null, "captureId": 7, "owner": "live" })
        );
        let last = serde_json::to_value(Final {
            text: "pytanie",
            language: None,
            duration_ms: 900,
            capture_id: Some(9),
            owner: Some(MicOwner::Hold),
            hold_id: Some(3),
            last: true,
        })
        .unwrap();
        assert_eq!(
            last,
            serde_json::json!({
                "text": "pytanie",
                "language": null,
                "durationMs": 900,
                "captureId": 9,
                "owner": "hold",
                "holdId": 3,
                "last": true,
            })
        );
    }

    #[test]
    fn what_was_heard_in_a_pause_is_the_sentence_only_when_nothing_was_said_after_it() {
        let mut pause = Pause::default();
        assert_eq!(pause.sentence(1, Some(9)), None);
        pause.keep(1, 9, "głośniej");
        assert_eq!(pause.sentence(1, Some(9)).as_deref(), Some("głośniej"));
        assert_eq!(pause.sentence(1, Some(9)), None, "said once");
        for (session, spoken) in [(1, Some(10)), (2, Some(9)), (1, None)] {
            pause.keep(1, 9, "głośniej");
            assert_eq!(pause.sentence(session, spoken), None);
        }
    }

    #[test]
    fn whoever_let_the_key_go_learns_that_nothing_was_said() {
        use tauri::Listener;
        let app = tauri::test::mock_builder().build(crate::context()).unwrap();
        let window =
            tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default()).build().unwrap();
        let (tx, rx) = mpsc::channel();
        window.listen("voice://final", move |event| {
            let _ = tx.send(serde_json::from_str::<serde_json::Value>(event.payload()).unwrap());
        });
        let mut controls = super::super::Controls::default();
        let (_, session) = controls.begin_with_wake(false, Some(MicOwner::Live), None);
        publish_session(app.handle(), &session, "", false, 0, true);
        let heard = rx.try_iter().collect::<Vec<_>>();
        assert_eq!(heard.len(), 1);
        assert_eq!((&heard[0]["text"], &heard[0]["owner"]), (&"".into(), &"live".into()));
    }

    #[test]
    fn silence_only() {
        for phrase in ["…?!", "", "   ", "..."] {
            assert!(silence(phrase));
        }
        assert!(!silence("Dziękuję. Otwórz Notatki."));
        assert!(!silence("wyślij!"));
    }

    #[test]
    fn tinyasr_restarts_on_crash_retries_on_empty_and_never_guesses() {
        let rt = Mutex::new(TinyRuntimeState::default());

        // 1. Helper crashes on first try -> restarted once and succeeds on the exact same audio.
        let mut attempts = 0usize;
        let mut restarts = 0usize;
        let text = recognize_tiny_resilient(&rt, TinyMode::Final, true, |step| match step {
            TinyStep::Restart => {
                restarts += 1;
                Ok(String::new())
            }
            TinyStep::Run(_) => {
                attempts += 1;
                if attempts == 1 {
                    Err("helper exited".into())
                } else {
                    Ok("Zrób commit na tym branchu".into())
                }
            }
        })
        .unwrap();
        assert_eq!(text, "Zrób commit na tym branchu");
        assert_eq!(attempts, 2);
        assert_eq!(restarts, 1);

        // 2. Empty first pass -> second RETRY pass rescues the recording.
        let mut modes = Vec::new();
        let text = recognize_tiny_resilient(&rt, TinyMode::Final, true, |step| match step {
            TinyStep::Restart => Ok(String::new()),
            TinyStep::Run(mode) => {
                modes.push(mode);
                if mode == TinyMode::Final {
                    Ok(String::new())
                } else {
                    Ok("worktree".into())
                }
            }
        })
        .unwrap();
        assert_eq!(text, "worktree");
        assert_eq!(modes, vec![TinyMode::Final, TinyMode::Retry]);

        // 3. Still empty after RETRY -> returns empty (never inserts guessed text) and marks unheard.
        let text = recognize_tiny_resilient(&rt, TinyMode::Final, true, |_| Ok(String::new()))
            .unwrap();
        assert!(text.is_empty());
        assert_eq!(rt.lock().unwrap().last_reason, Some("unheard"));

        // 4. Speech language defaults to Polish regardless of empty/unknown values and preserves manual EN.
        assert_eq!(speech_lang_from_setting(""), "pl");
        assert_eq!(speech_lang_from_setting("pl"), "pl");
        assert_eq!(speech_lang_from_setting("en"), "en");
        assert_eq!(speech_lang_from_setting("EN"), "en");
        assert_eq!(speech_lang_from_setting("de"), "pl");
    }

    #[test]
    fn command_hints_use_commands_inflected_apps_and_sites_without_dev_jargon() {
        assert_eq!(hint_profile_for_owner(Some(MicOwner::Live)), HintProfile::Commands);
        assert_eq!(hint_profile_for_owner(Some(MicOwner::Wake)), HintProfile::Commands);
        assert_eq!(hint_profile_for_owner(Some(MicOwner::Chat)), HintProfile::Dictation);
        assert_eq!(hint_profile_for_owner(Some(MicOwner::Hold)), HintProfile::Dictation);
        assert_eq!(hint_profile_for_owner(None), HintProfile::Dictation);

        let apps = vec![
            "Safari".to_string(),
            "Brave Browser".to_string(),
            "Google Chrome".to_string(),
            "Notes".to_string(),
            "Finder".to_string(),
            "Slack".to_string(),
            "Obsidian".to_string(),
        ];
        let hints = collect_command_hints_from_apps("pl", &apps);
        assert!(hints.len() <= MAX_HINTS);
        for required in [
            "otwórz",
            "wejdź w",
            "wejdź na",
            "kliknij",
            "naciśnij",
            "przewiń",
            "wpisz",
            "zamknij",
            "Allegro",
            "YouTube",
            "Brave'a",
            "Chrome'a",
            "Notatki",
            "Findera",
            "Slacka",
            "Obsidiana",
        ] {
            assert!(
                hints.iter().any(|h| h == required),
                "missing expected command hint {required:?} in {hints:?}"
            );
        }
        for dev_word in ["commit", "branch", "worktree", "TypeScript", "pnpm", "tmux", "Docker"] {
            assert!(
                !hints.iter().any(|h| h.eq_ignore_ascii_case(dev_word)),
                "dev word {dev_word:?} leaked into command hints"
            );
        }
    }

    #[test]
    fn barge_transcript_verdict_filters_murmurs_and_echo_but_always_accepts_stop_and_czekaj() {
        // Brief "mhm" / "aha" / cough (empty) never interrupt Desk or emit commands.
        for sound in ["", "...", "mhm", "Mhm.", "aha", "Ekhm!"] {
            assert_eq!(
                evaluate_barge_transcript(sound, 0.3, true, false),
                BargeVerdict::ResumeMurmur,
                "{sound:?}"
            );
        }
        // Desk's own echoed words resume playback and teach CutIn.
        assert_eq!(
            evaluate_barge_transcript("otwieram ustawienia", 0.9, true, true),
            BargeVerdict::ResumeEcho
        );
        // "Stop" and "Czekaj" ALWAYS confirm barge-in immediately, even with high echo likeness.
        for word in ["Stop.", "Czekaj!", "Przerwij", "Anuluj."] {
            assert_eq!(
                evaluate_barge_transcript(word, 0.99, true, true),
                BargeVerdict::Publish {
                    confirm_barge: true,
                    by_word: true,
                },
                "{word:?}"
            );
        }
        // Real human request confirms barge-in and publishes.
        assert_eq!(
            evaluate_barge_transcript("Otwórz przeglądarkę.", 0.5, true, false),
            BargeVerdict::Publish {
                confirm_barge: true,
                by_word: false,
            }
        );
    }

    #[test]
    fn live_and_hold_await_empty_final_on_silence() {
        assert!(awaits_empty_final(false, Some(MicOwner::Live)));
        assert!(awaits_empty_final(false, Some(MicOwner::Hold)));
        assert!(!awaits_empty_final(true, Some(MicOwner::Hold)));
        assert!(!awaits_empty_final(false, Some(MicOwner::Chat)));
        assert!(!awaits_empty_final(false, Some(MicOwner::Call)));
        assert!(!awaits_empty_final(false, Some(MicOwner::Wake)));
        assert!(!awaits_empty_final(false, None));
    }
}
