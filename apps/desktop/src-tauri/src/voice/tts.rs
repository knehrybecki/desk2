//! Text-to-speech backend with a pluggable engine trait:
//! 1. Reverb-TTS (`software-mansion/Reverb-TTS`, weights CC BY-NC 4.0) run as a
//!    bundled sidecar next to the executable using verified on-disk weights.
//! 2. The operating system voice as fallback so calls work out of the box
//!    (macOS `/usr/bin/say -v Zosia`, Windows SAPI via
//!    `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`,
//!    Linux `/usr/bin/espeak-ng` or `/usr/local/bin/espeak-ng -v pl`).
//!
//! Security: text is always passed via stdin, never interpolated into a shell
//! command or PowerShell script.
use super::model::{DownloadEvent, ModelInfo, Progress, percent};
use super::reverb_download::{self, Range, Response};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Emitter, Manager};

pub const MODEL_ID: &str = "reverb";
pub const MODEL_NAME: &str = "Reverb-TTS";
pub const MODEL_KIND: &str = "głos agentów";
pub const REVERB_HF_REPO: &str = "ggml-org/Reverb-TTS-GGUF";
pub const REVERB_LICENSE: &str = "CC BY-NC 4.0";
pub const POLISH_VOICE_PRESET: &str = "pl_male_standard";
/// Sum of the complete backbone and audio decoder, not only the language model.
const REVERB_ESTIMATED_BYTES: u64 = 1_001_636_896;
const CANCELLED: &str = "Pobieranie przerwano";

pub const SPEAKING_EVENT: &str = "voice://speaking";
pub const CALL_INCOMING_EVENT: &str = "call://incoming";

pub struct ReverbPart {
    pub name: &'static str,
    pub repo_path: &'static str,
    pub bytes: u64,
    pub sha256: Option<&'static str>,
}

// Weights are NOT bundled and NEVER committed (CC BY-NC 4.0, non-commercial).
// The previous MLX .pte manifest omitted the audio decoder. The source-built
// helper uses the complete upstream GGUF backbone + codec with Metal on Mac.
// Existing .pte files are left untouched. Model license is NOT the code license.
pub const REVERB_REV: Option<&'static str> = Some("706226c697997cf13153342a684eb642b7700a37");

pub const REVERB_FILES: [ReverbPart; 2] = [
    ReverbPart {
        name: "Reverb-TTS-Q8_0.gguf",
        repo_path: "Reverb-TTS-Q8_0.gguf",
        bytes: 350_674_176,
        sha256: Some("c0b7f76360050d9c1fec0f33ffa9f4adad958919c93ea499e65e20a6d9af4e1b"),
    },
    ReverbPart {
        name: "mmproj-Reverb-TTS-F16.gguf",
        repo_path: "mmproj-Reverb-TTS-F16.gguf",
        bytes: 650_962_720,
        sha256: Some("eb744678b1ebb052d85c12286146f29a9a118122191031ecf2295dde54beb2c5"),
    },
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct EngineStatus {
    pub engine: &'static str,
    pub reason: Option<&'static str>,
}

fn engine_status(supported: bool, helper: bool, weights: bool, failed: bool, system: bool) -> EngineStatus {
    let reason = if !supported { Some("unsupported_platform") }
        else if !helper { Some("helper_missing") }
        else if !weights { Some("weights_missing") }
        else if failed { Some("start_failed") }
        else { None };
    EngineStatus { engine: if reason.is_none() { "reverb" } else if system { "system" } else { "unavailable" }, reason }
}

/// Payload emitted on `voice://speaking`.
#[derive(Clone, Serialize, Debug, PartialEq, Eq)]
pub struct SpeakingEvent {
    pub state: &'static str,
    pub text: String,
}

/// Payload emitted on `call://incoming` when an agent calls the user.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IncomingCall {
    pub id: String,
    pub agent: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow_id: Option<String>,
}

/// A process invocation prepared by a TTS engine. `stdin` carries the text so
/// untrusted output can never be parsed as flags or shell syntax.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpeakCommand {
    pub program: String,
    pub args: Vec<String>,
    pub stdin: Option<String>,
}

pub trait TtsEngine: Send + Sync {
    #[allow(dead_code)] // used in tests and for logging which engine spoke
    fn id(&self) -> &'static str;
    fn available(&self) -> bool;
    fn build_command(&self, text: &str) -> Result<SpeakCommand, String>;
}

/// Picks the first available engine in priority order (Reverb-TTS, then system).
pub fn select_engine<'a>(engines: &[&'a dyn TtsEngine]) -> Result<&'a dyn TtsEngine, String> {
    engines
        .iter()
        .copied()
        .find(|engine| engine.available())
        .ok_or_else(|| missing_engine_error(Os::current()))
}

fn missing_engine_error(os: Os) -> String {
    match os {
        Os::Linux => tr!(
            "Brak silnika mowy. Zainstaluj espeak-ng (np. apt install espeak-ng) lub pobierz Reverb-TTS.",
            "No speech engine found. Install espeak-ng (e.g. apt install espeak-ng) or download Reverb-TTS."
        )
        .into(),
        _ => tr!(
            "Brak dostępnego silnika mowy. Pobierz Reverb-TTS lub sprawdź głos systemowy.",
            "No speech engine available. Download Reverb-TTS or check the system voice."
        )
        .into(),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Os {
    MacOs,
    Windows,
    Linux,
    Other,
}

impl Os {
    pub fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::MacOs
        } else if cfg!(target_os = "windows") {
            Self::Windows
        } else if cfg!(target_os = "linux") {
            Self::Linux
        } else {
            Self::Other
        }
    }
}

const MACOS_SAY_PATH: &str = "/usr/bin/say";
const WINDOWS_DEFAULT_SYSTEM_ROOT: &str = r"C:\Windows";
const WINDOWS_POWERSHELL_REL: &str = r"System32\WindowsPowerShell\v1.0\powershell.exe";
const LINUX_ESPEAK_PATHS: [&str; 2] = ["/usr/bin/espeak-ng", "/usr/local/bin/espeak-ng"];

const MAX_CALL_SHORT_FIELD_CHARS: usize = 120;
const MAX_CALL_TEXT_FIELD_CHARS: usize = 300;
const MAX_CALL_PROMPT_CHARS: usize = 4000;

// Reads UTF-8 text from stdin so arbitrary text never enters the PowerShell script.
const WINDOWS_SAPI_SCRIPT: &str = concat!(
    "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; ",
    "Add-Type -AssemblyName System.Speech; ",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ",
    "$pl = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'pl*' } | Select-Object -First 1; ",
    "if ($pl) { $s.SelectVoice($pl.VoiceInfo.Name) }; ",
    "$t = [Console]::In.ReadToEnd(); ",
    "if ($t.Length -gt 0) { $s.Speak($t) }",
);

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

fn is_windows_drive_root(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 3
        && b[0].is_ascii_alphabetic()
        && b[1] == b':'
        && (b[2] == b'\\' || b[2] == b'/')
}

fn windows_powershell_path(system_root: Option<&str>) -> String {
    let root = system_root
        .map(str::trim)
        .filter(|s| is_windows_drive_root(s) && !s.split(['\\', '/']).any(|part| part == ".."))
        .unwrap_or(WINDOWS_DEFAULT_SYSTEM_ROOT);
    let root = root.trim_end_matches(['\\', '/']);
    format!(r"{root}\{WINDOWS_POWERSHELL_REL}")
}

fn linux_espeak_path(exists: impl Fn(&Path) -> bool) -> Option<&'static str> {
    LINUX_ESPEAK_PATHS
        .into_iter()
        .find(|candidate| exists(Path::new(candidate)))
}

fn resolve_system_program(
    os: Os,
    system_root: Option<&str>,
    exists: impl Fn(&Path) -> bool,
) -> Option<String> {
    match os {
        Os::MacOs => exists(Path::new(MACOS_SAY_PATH)).then(|| MACOS_SAY_PATH.into()),
        Os::Windows => {
            let path = windows_powershell_path(system_root);
            exists(Path::new(&path)).then_some(path)
        }
        Os::Linux => linux_espeak_path(exists).map(Into::into),
        Os::Other => None,
    }
}

fn system_args(os: Os) -> Result<Vec<String>, String> {
    match os {
        Os::MacOs => Ok(vec!["-v".into(), "Zosia".into(), "-f".into(), "-".into()]),
        Os::Windows => Ok(vec![
            "-NoProfile".into(),
            "-NonInteractive".into(),
            "-Command".into(),
            WINDOWS_SAPI_SCRIPT.into(),
        ]),
        Os::Linux => Ok(vec!["-v".into(), "pl".into(), "--stdin".into()]),
        Os::Other => Err(missing_engine_error(os)),
    }
}

#[cfg(test)]
fn build_system_command_with(
    os: Os,
    text: &str,
    system_root: Option<&str>,
    exists: impl Fn(&Path) -> bool,
) -> Result<SpeakCommand, String> {
    let program = match os {
        Os::MacOs => MACOS_SAY_PATH.into(),
        Os::Windows => windows_powershell_path(system_root),
        Os::Linux => linux_espeak_path(exists)
            .ok_or_else(|| missing_engine_error(os))?
            .into(),
        Os::Other => return Err(missing_engine_error(os)),
    };
    Ok(SpeakCommand {
        program,
        args: system_args(os)?,
        stdin: Some(text.to_string()),
    })
}


pub struct SystemEngine {
    os: Os,
}

impl Default for SystemEngine {
    fn default() -> Self {
        Self { os: Os::current() }
    }
}

impl SystemEngine {
    fn program_present(&self) -> bool {
        let system_root = std::env::var("SystemRoot").ok();
        resolve_system_program(self.os, system_root.as_deref(), is_executable_file).is_some()
    }
}

impl TtsEngine for SystemEngine {
    fn id(&self) -> &'static str {
        "system"
    }

    fn available(&self) -> bool {
        self.program_present()
    }

    fn build_command(&self, text: &str) -> Result<SpeakCommand, String> {
        let system_root = std::env::var("SystemRoot").ok();
        let program = resolve_system_program(self.os, system_root.as_deref(), is_executable_file)
            .ok_or_else(|| missing_engine_error(self.os))?;
        Ok(SpeakCommand {
            program,
            args: system_args(self.os)?,
            stdin: Some(text.to_string()),
        })
    }
}

fn reverb_helper_candidates(
    exe_dir: &Path,
    target_triple: Option<&str>,
    windows: bool,
) -> Vec<PathBuf> {
    let ext = if windows { ".exe" } else { "" };
    let mut candidates = vec![exe_dir.join(format!("reverb-tts-helper{ext}"))];
    if let Some(triple) = target_triple.filter(|t| !t.is_empty()) {
        candidates.push(exe_dir.join(format!("reverb-tts-helper-{triple}{ext}")));
    }
    candidates
}

fn resolve_reverb_helper(
    exe_dir: Option<&Path>,
    target_triple: Option<&str>,
    debug_override: Option<&std::ffi::OsStr>,
    windows: bool,
) -> Option<PathBuf> {
    if let Some(custom) = debug_override.filter(|v| !v.is_empty()) {
        let path = PathBuf::from(custom);
        if path.is_absolute() && is_executable_file(&path) {
            return Some(path);
        }
    }
    let dir = exe_dir?;
    reverb_helper_candidates(dir, target_triple, windows)
        .into_iter()
        .find(|p| is_regular_executable_file(p))
}

/// Locates the bundled Reverb-TTS sidecar next to the main executable
/// (Tauri `externalBin` convention). Never searches `PATH` or the support/data
/// directory. `DESK_REVERB_BIN` is honoured only in debug builds.
pub fn find_reverb_helper() -> Option<PathBuf> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    #[cfg(debug_assertions)]
    let debug_override = std::env::var_os("DESK_REVERB_BIN");
    #[cfg(not(debug_assertions))]
    let debug_override: Option<std::ffi::OsString> = None;
    resolve_reverb_helper(
        exe_dir.as_deref(),
        option_env!("DESK_TARGET_TRIPLE"),
        debug_override.as_deref(),
        cfg!(windows),
    )
}

pub fn build_reverb_command(helper: &Path, model_dir: &Path, text: &str) -> SpeakCommand {
    SpeakCommand {
        program: helper.to_string_lossy().into_owned(),
        args: vec![
            "--model-dir".into(),
            model_dir.to_string_lossy().into_owned(),
            "--language".into(),
            "pl".into(),
            "--voice".into(),
            POLISH_VOICE_PRESET.into(),
            "--stdin".into(),
        ],
        stdin: Some(text.to_string()),
    }
}

pub struct ReverbEngine {
    model: Arc<ReverbModel>,
}

impl ReverbEngine {
    pub fn new(model: Arc<ReverbModel>) -> Self {
        Self { model }
    }
}

impl TtsEngine for ReverbEngine {
    fn id(&self) -> &'static str {
        MODEL_ID
    }

    fn available(&self) -> bool {
        cfg!(target_os = "macos") && self.model.ready() && find_reverb_helper().is_some()
    }

    fn build_command(&self, text: &str) -> Result<SpeakCommand, String> {
        if !self.model.ready() {
            return Err(tr!(
                "Najpierw pobierz model Reverb-TTS",
                "Download Reverb-TTS first"
            )
            .into());
        }
        let helper = find_reverb_helper().ok_or_else(|| {
            tr!(
                "Brak dołączonej binarki pomocniczej reverb-tts-helper w pakiecie aplikacji.",
                "Missing bundled reverb-tts-helper sidecar in the app bundle."
            )
            .to_string()
        })?;
        Ok(build_reverb_command(&helper, self.model.dir(), text))
    }
}

#[derive(Debug)]
struct Snapshot {
    ready: bool,
    downloading: bool,
    downloaded_bytes: u64,
    total_bytes: u64,
}

#[derive(Default)]
struct ReadyCache {
    epoch: u64,
    ready: Option<bool>,
}

pub(crate) struct DownloadGuard(Arc<ReverbModel>);

impl Drop for DownloadGuard {
    fn drop(&mut self) {
        self.0.downloading.store(false, Ordering::Release);
    }
}

/// Manages Reverb-TTS weights on disk with pinned commit URL + SHA-256 +
/// temp file + atomic rename, mirroring `voice/model.rs`.
pub struct ReverbModel {
    dir: PathBuf,
    download: Mutex<()>,
    downloading: AtomicBool,
    verified: Mutex<HashMap<&'static str, SystemTime>>,
    ready_cache: Mutex<ReadyCache>,
    cancel: AtomicBool,
    inflight: AtomicU64,
    error: Mutex<Option<String>>,
}

impl ReverbModel {
    pub fn new(support: &Path) -> Self {
        Self {
            dir: support.join("voice").join("reverb-tts-gguf-v1"),
            download: Mutex::new(()),
            downloading: AtomicBool::new(false),
            verified: Mutex::default(),
            ready_cache: Mutex::default(),
            cancel: AtomicBool::new(false),
            inflight: AtomicU64::new(0),
            error: Mutex::default(),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn is_pinned(rev: Option<&str>, files: &[ReverbPart]) -> bool {
        rev.is_some_and(|r| !r.is_empty())
            && !files.is_empty()
            && files.iter().all(|p| p.bytes > 0)
            && files.iter().all(|p| p.sha256.is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())))
    }

    pub fn url_for(rev: &str, repo_path: &str) -> String {
        format!("https://huggingface.co/{REVERB_HF_REPO}/resolve/{rev}/{repo_path}")
    }

    fn metadata(&self, part: &ReverbPart) -> Option<fs::Metadata> {
        if part.bytes == 0 {
            return None;
        }
        self.dir
            .join(part.name)
            .symlink_metadata()
            .ok()
            .filter(|m| m.is_file() && m.len() == part.bytes)
    }

    fn valid(&self, part: &ReverbPart) -> bool {
        let Some(meta) = self.metadata(part) else {
            return false;
        };
        if part.sha256.is_none() {
            return true;
        }
        let modified = meta.modified().ok();
        if modified.is_some() && self.verified.lock().unwrap().get(part.name).copied() == modified
        {
            return true;
        }
        let Ok(file) = File::open(self.dir.join(part.name)) else {
            return false;
        };
        if part.copy_verified(file, io::sink(), |_| {}).is_err() {
            return false;
        }
        if let Some(time) = modified {
            self.verified.lock().unwrap().insert(part.name, time);
        }
        true
    }

    fn is_downloading(&self) -> bool {
        self.downloading.load(Ordering::Acquire) || self.download.try_lock().is_err()
    }

    pub fn cached_ready(&self) -> Option<bool> {
        self.ready_cache.lock().unwrap().ready
    }

    fn begin_ready_check(&self) -> u64 {
        self.ready_cache.lock().unwrap().epoch
    }

    fn finish_ready_check(&self, epoch: u64, ready: bool) {
        let mut cache = self.ready_cache.lock().unwrap();
        if cache.epoch == epoch {
            cache.ready = Some(ready);
        }
    }

    fn set_ready_authoritative(&self, ready: bool) {
        let mut cache = self.ready_cache.lock().unwrap();
        cache.epoch = cache.epoch.wrapping_add(1);
        cache.ready = Some(ready);
    }

    pub fn refresh_ready(&self) -> bool {
        self.status(REVERB_REV, &REVERB_FILES).ready
    }

    pub(crate) fn current_progress(&self, rev: Option<&str>, files: &[ReverbPart]) -> Progress {
        let total_bytes = if Self::is_pinned(rev, files) {
            files.iter().map(|p| p.bytes).sum()
        } else {
            REVERB_ESTIMATED_BYTES
        };
        let downloaded_bytes = self.inflight.load(Ordering::Acquire).min(total_bytes);
        Progress {
            downloaded_bytes,
            total_bytes,
        }
    }

    pub(crate) fn try_begin_download(self: &Arc<Self>) -> Option<DownloadGuard> {
        if self
            .downloading
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return None;
        }
        if self.download.try_lock().is_err() {
            self.downloading.store(false, Ordering::Release);
            return None;
        }
        self.cancel.store(false, Ordering::Release);
        Some(DownloadGuard(Arc::clone(self)))
    }

    fn status(&self, rev: Option<&str>, files: &[ReverbPart]) -> Snapshot {
        let epoch = self.begin_ready_check();
        let pinned = Self::is_pinned(rev, files);
        let verified_bytes: u64 = if pinned { files.iter().filter(|p| self.valid(p)).map(|p| p.bytes).sum() } else { 0 };
        let downloaded_bytes = verified_bytes + if pinned {
            files.iter().filter(|p| !self.valid(p)).map(|p| reverb_download::partial_bytes(p, &Self::url_for(rev.unwrap(), p.repo_path), &self.dir)).sum()
        } else { 0 };
        let total_bytes = if pinned {
            files.iter().map(|p| p.bytes).sum()
        } else {
            REVERB_ESTIMATED_BYTES
        };
        let ready = pinned && verified_bytes == total_bytes;
        self.finish_ready_check(epoch, ready);
        Snapshot {
            ready,
            downloading: self.is_downloading(),
            downloaded_bytes,
            total_bytes,
        }
    }

    pub fn ready(&self) -> bool {
        self.cached_ready().unwrap_or(false)
    }

    pub fn model_info(&self) -> ModelInfo {
        self.info_with(REVERB_REV, &REVERB_FILES)
    }

    fn info_with(&self, rev: Option<&str>, files: &[ReverbPart]) -> ModelInfo {
        let snap = self.status(rev, files);
        let error = self.error.lock().unwrap().clone();
        let (state, progress) = if snap.ready {
            ("ready", 100)
        } else if snap.downloading {
            let bytes = self
                .inflight
                .load(Ordering::Acquire)
                .max(snap.downloaded_bytes);
            ("downloading", percent(bytes, snap.total_bytes))
        } else if error.is_some() {
            ("error", percent(snap.downloaded_bytes, snap.total_bytes))
        } else {
            ("missing", percent(snap.downloaded_bytes, snap.total_bytes))
        };
        ModelInfo {
            id: MODEL_ID,
            name: MODEL_NAME,
            kind: MODEL_KIND,
            size_bytes: snap.total_bytes,
            recommended: true,
            state,
            progress,
            error,
        }
    }

    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
    }

    #[cfg(test)]
    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub(crate) fn install<R: Read>(
        &self,
        rev: Option<&str>,
        files: &[ReverbPart],
        mut fetch: impl FnMut(&str) -> Result<R, String>,
        emit: impl FnMut(Progress),
    ) -> Result<(), String> {
        self.install_resuming(rev, files, |url, _| fetch(url).map(|body| Response { status: 200, etag: None, content_range: None, body }), emit)
    }

    fn install_resuming<R: Read>(
        &self,
        rev: Option<&str>,
        files: &[ReverbPart],
        mut fetch: impl FnMut(&str, Option<&Range>) -> Result<Response<R>, String>,
        mut emit: impl FnMut(Progress),
    ) -> Result<(), String> {
        let _guard = self
            .download
            .try_lock()
            .map_err(|_| "Reverb-TTS download already in progress")?;
        *self.error.lock().unwrap() = None;
        let Some(rev) = rev.filter(|r| !r.is_empty()) else {
            let msg = format!(
                "Brak przypiętego commita i sum SHA-256 dla wag {REVERB_HF_REPO} ({REVERB_LICENSE}). Pobieranie jest wyłączone do czasu uzupełnienia manifestu; używam głosu systemowego."
            );
            self.set_ready_authoritative(false);
            *self.error.lock().unwrap() = Some(msg.clone());
            return Err(msg);
        };
        if !Self::is_pinned(Some(rev), files) {
            let msg = format!(
                "Manifest wag {REVERB_HF_REPO} nie ma kompletnych rozmiarów i sum SHA-256; pobieranie jest wyłączone."
            );
            self.set_ready_authoritative(false);
            *self.error.lock().unwrap() = Some(msg.clone());
            return Err(msg);
        }
        let result = self.fetch_all(rev, files, &mut fetch, &mut emit);
        self.inflight.store(0, Ordering::Release);
        match &result {
            Ok(()) => self.set_ready_authoritative(true),
            Err(e) if !e.ends_with(CANCELLED) => {
                *self.error.lock().unwrap() = Some(e.clone());
            }
            Err(_) => {}
        }
        result
    }

    fn fetch_all<R: Read>(
        &self,
        rev: &str,
        files: &[ReverbPart],
        fetch: &mut impl FnMut(&str, Option<&Range>) -> Result<Response<R>, String>,
        emit: &mut impl FnMut(Progress),
    ) -> Result<(), String> {
        if self.cancel.load(Ordering::Acquire) {
            return Err(CANCELLED.into());
        }
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let total_bytes = files.iter().map(|p| p.bytes).sum();
        let mut done = 0;
        for part in files {
            if self.cancel.load(Ordering::Acquire) {
                return Err(CANCELLED.into());
            }
            let file = part.name;
            let mut progress = |n| {
                self.inflight.store(done + n, Ordering::Release);
                emit(Progress {
                    downloaded_bytes: done + n,
                    total_bytes,
                })
            };
            if !self.valid(part) {
                if self.cancel.load(Ordering::Acquire) {
                    return Err(CANCELLED.into());
                }
                let url = Self::url_for(rev, part.repo_path);
                reverb_download::transfer(part, &url, &self.dir, &self.cancel, fetch, &mut progress)
                    .map_err(|e| format!("{file}: {e}"))?;
                if let Ok(time) = fs::metadata(self.dir.join(file)).and_then(|m| m.modified()) {
                    self.verified.lock().unwrap().insert(file, time);
                }
            }
            progress(part.bytes);
            done += part.bytes;
        }
        Ok(())
    }
}

impl ReverbPart {
    pub(super) fn copy_verified(
        &self,
        mut src: impl Read,
        mut dst: impl Write,
        mut progress: impl FnMut(u64),
    ) -> io::Result<()> {
        let mut buf = vec![0; 128 * 1024];
        let mut hash = Sha256::new();
        let mut len = 0;
        let mut reported = 0;
        loop {
            let n = src.read(&mut buf)?;
            if n == 0 {
                break;
            }
            len += n as u64;
            if len > self.bytes {
                return Err(io::Error::other("exceeds published size"));
            }
            hash.update(&buf[..n]);
            dst.write_all(&buf[..n])?;
            if len - reported >= 1024 * 1024 && len < self.bytes {
                progress(len);
                reported = len;
            }
        }
        if len != self.bytes {
            return Err(io::Error::other(format!(
                "expected {} bytes, got {len}",
                self.bytes
            )));
        }
        if let Some(expected) = self.sha256
            && format!("{:x}", hash.finalize()) != expected
        {
            return Err(io::Error::other("SHA-256 mismatch"));
        }
        Ok(())
    }
}

fn begin_reverb_download(
    model: &Arc<ReverbModel>,
    rev: Option<&str>,
    files: &[ReverbPart],
    spawn: impl FnOnce(DownloadGuard) -> Result<(), String>,
    emit: impl FnOnce(DownloadEvent),
) -> Result<(), String> {
    let Some(guard) = model.try_begin_download() else {
        let p = model.current_progress(rev, files);
        emit(DownloadEvent {
            model_id: MODEL_ID,
            downloaded_bytes: p.downloaded_bytes,
            total_bytes: p.total_bytes,
            percent: percent(p.downloaded_bytes, p.total_bytes),
            done: false,
            error: None,
        });
        return Ok(());
    };
    spawn(guard)
}

/// Starts a background Reverb-TTS download (or emits a clear error when the
/// manifest is unpinned). Progress and outcome arrive on `voice://download`.
pub(crate) fn start_reverb_download(app: &AppHandle) -> Result<(), String> {
    let model = app.state::<Arc<ReverbModel>>().inner().clone();
    let handle = app.clone();
    let worker_model = model.clone();
    begin_reverb_download(
        &model,
        REVERB_REV,
        &REVERB_FILES,
        move |guard| {
            thread::Builder::new()
                .name("voice-tts-download".into())
                .spawn(move || {
                    let client = ureq::AgentBuilder::new()
                        .https_only(true)
                        .timeout_connect(Duration::from_secs(20))
                        .timeout_read(Duration::from_secs(60))
                        .build();
                    let result = worker_model.install_resuming(
                        REVERB_REV,
                        &REVERB_FILES,
                        |url, range| {
                            let mut request = client.get(url);
                            if let Some(range) = range {
                                request = request.set("Range", &format!("bytes={}-", range.start)).set("If-Range", &range.etag);
                            }
                            let response = match request.call() {
                                Ok(response) | Err(ureq::Error::Status(_, response)) => response,
                                Err(e) => return Err(format!("Pobieranie Reverb: {e}")),
                            };
                            Ok(Response { status: response.status(), etag: response.header("ETag").map(str::to_string),
                                content_range: response.header("Content-Range").map(str::to_string), body: response.into_reader() })
                        },
                        |p| {
                            super::model::emit_download(
                                &handle,
                                DownloadEvent {
                                    model_id: MODEL_ID,
                                    downloaded_bytes: p.downloaded_bytes,
                                    total_bytes: p.total_bytes,
                                    percent: percent(p.downloaded_bytes, p.total_bytes),
                                    done: false,
                                    error: None,
                                },
                            );
                        },
                    );
                    let snap = worker_model.status(REVERB_REV, &REVERB_FILES);
                    let (downloaded_bytes, error) = match result {
                        Ok(()) => (snap.total_bytes, None),
                        Err(e) => (snap.downloaded_bytes, Some(e)),
                    };
                    drop(guard);
                    super::model::emit_download(
                        &handle,
                        DownloadEvent {
                            model_id: MODEL_ID,
                            downloaded_bytes,
                            total_bytes: snap.total_bytes,
                            percent: percent(downloaded_bytes, snap.total_bytes),
                            done: true,
                            error,
                        },
                    );
                })
                .map(|_| ())
                .map_err(|e| e.to_string())
        },
        |event| super::model::emit_download(app, event),
    )
}

struct QueueState {
    queue: VecDeque<String>,
    generation: u64,
    worker_started: bool,
}

struct Inner {
    state: Mutex<QueueState>,
    cv: Condvar,
    active_child: Mutex<Option<Child>>,
    reverb: ReverbEngine,
    system: SystemEngine,
    reverb_failed: AtomicBool,
    speaking: AtomicBool,
    playback_tail: Mutex<Option<Instant>>,
    helper_control: Arc<super::reverb_session::Control>,
    shutdown: AtomicBool,
}

impl Inner {
    fn is_current(&self, generation: u64) -> bool {
        self.state.lock().unwrap().generation == generation
    }

    fn select(&self) -> Result<&dyn TtsEngine, String> {
        if self.reverb_failed.load(Ordering::Acquire) {
            return self.system.available().then_some(&self.system as &dyn TtsEngine)
                .ok_or_else(|| missing_engine_error(Os::current()));
        }
        let engines: [&dyn TtsEngine; 2] = [&self.reverb, &self.system];
        select_engine(&engines)
    }

    fn status(&self) -> EngineStatus {
        engine_status(cfg!(target_os = "macos"), find_reverb_helper().is_some(),
            self.reverb.model.ready(), self.reverb_failed.load(Ordering::Acquire), self.system.available())
    }

    fn playback(&self, active: bool) {
        self.speaking.store(active, Ordering::Release);
        *self.playback_tail.lock().unwrap() = (!active).then(|| Instant::now() + Duration::from_millis(800));
    }

    fn stop(&self) {
        {
            let mut st = self.state.lock().unwrap();
            st.generation = st.generation.wrapping_add(1);
            st.queue.clear();
        }
        let child = self.active_child.lock().unwrap().take();
        if let Some(child) = child {
            kill_process_tree(child);
        }
        // Cancel only the active generation and buffered audio, not the warm helper.
        self.helper_control.cancel();
        self.playback(false);
    }
}

pub struct Tts {
    inner: Arc<Inner>,
}

impl Tts {
    pub fn new(support: &Path, reverb_model: Arc<ReverbModel>) -> Self {
        let _ = support;
        Self {
            inner: Arc::new(Inner {
                state: Mutex::new(QueueState {
                    queue: VecDeque::new(),
                    generation: 0,
                    worker_started: false,
                }),
                cv: Condvar::new(),
                active_child: Mutex::new(None),
                reverb: ReverbEngine::new(reverb_model),
                system: SystemEngine::default(),
                reverb_failed: AtomicBool::new(false),
                speaking: AtomicBool::new(false),
                playback_tail: Mutex::new(None),
                helper_control: Arc::default(),
                shutdown: AtomicBool::new(false),
            }),
        }
    }

    /// Validates an engine is available, queues `text`, and returns immediately.
    pub fn speak(&self, app: &AppHandle, text: String) -> Result<(), String> {
        let text = text.trim().to_string();
        if text.is_empty() {
            return Ok(());
        }
        if text.len() > 8000 { return Err("Tekst do przeczytania jest za długi (maksymalnie 8000 bajtów)".into()); }
        let _ = self.inner.select()?;
        let mut st = self.inner.state.lock().unwrap();
        if st.queue.len() >= 32 { return Err("Kolejka głosu jest pełna".into()); }
        if !st.worker_started {
            let inner = Arc::clone(&self.inner);
            let handle = app.clone();
            thread::Builder::new()
                .name("voice-tts".into())
                .spawn(move || worker_loop(handle, inner))
                .map_err(|e| e.to_string())?;
            st.worker_started = true;
        }
        st.queue.push_back(text);
        self.inner.cv.notify_one();
        Ok(())
    }

    /// Stops current playback and clears every queued sentence.
    pub fn stop(&self) {
        self.inner.stop();
    }

    pub fn status(&self) -> EngineStatus { self.inner.status() }

    /// Also suppress recognition of the audio tail after playback stops.
    pub fn is_speaking(&self) -> bool {
        self.inner.speaking.load(Ordering::Acquire)
            || self.inner.playback_tail.lock().unwrap().is_some_and(|until| Instant::now() < until)
    }
}

#[tauri::command]
pub fn voice_tts_retry(app: AppHandle) -> Result<EngineStatus, String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err(tr!("Desk jest zablokowany", "Desk is locked").into());
    }
    let tts = app.state::<Tts>();
    tts.inner.reverb_failed.store(false, Ordering::Release);
    Ok(tts.status())
}

impl Drop for Tts {
    fn drop(&mut self) {
        self.inner.stop();
        self.inner.shutdown.store(true, Ordering::Release);
        self.inner.cv.notify_one();
    }
}

fn process_utterance(
    inner: &Inner,
    my_gen: u64,
    text: &str,
    build: impl FnOnce() -> Result<SpeakCommand, String>,
    run: impl FnOnce(&Inner, u64, SpeakCommand) -> Result<(), String>,
    mut emit: impl FnMut(&'static str, &str),
    mut on_error: impl FnMut(String),
) {
    if !inner.is_current(my_gen) {
        return;
    }
    let command = match build() {
        Ok(cmd) => cmd,
        Err(e) => {
            if inner.is_current(my_gen) {
                on_error(e);
            }
            return;
        }
    };
    if !inner.is_current(my_gen) {
        return;
    }
    emit("start", text);
    let outcome = run(inner, my_gen, command);
    if inner.is_current(my_gen) {
        emit("end", text);
    }
    if let Err(e) = outcome
        && inner.is_current(my_gen)
    {
        on_error(e);
    }
}

fn worker_loop(app: AppHandle, inner: Arc<Inner>) {
    let mut helper = super::reverb_session::Session::new(inner.helper_control.clone());
    loop {
        let (text, my_gen) = {
            let mut st = inner.state.lock().unwrap();
            loop {
                if inner.shutdown.load(Ordering::Acquire) { return; }
                if let Some(text) = st.queue.pop_front() {
                    break (text, st.generation);
                }
                st = inner.cv.wait_timeout(st, Duration::from_secs(1)).unwrap().0;
                helper.idle();
            }
        };
        let engine = inner.status();
        let _ = app.emit_to("main", "voice://engine", engine.clone());
        process_utterance(
            &inner,
            my_gen,
            &text,
            || inner.select().and_then(|e| e.build_command(&text)),
            |inner, generation, spec| {
                if engine.engine == "reverb" {
                    helper.speak(&spec, || inner.is_current(generation), |file| {
                        super::playback::play_wav(&app, file, || inner.is_current(generation))
                    })
                } else { run_speak_command(inner, generation, spec) }
            },
            |state, t| {
                inner.playback(state == "start");
                emit_speaking(&app, state, t);
            },
            |e| {
                if engine.engine == "reverb" {
                    inner.reverb_failed.store(true, Ordering::Release);
                    let _ = app.emit_to("main", "voice://engine", inner.status());
                }
                super::error(&app, e);
            },
        );
    }
}

fn run_speak_command(inner: &Inner, my_gen: u64, spec: SpeakCommand) -> Result<(), String> {
    let started = Instant::now();
    let mut cmd = Command::new(&spec.program);
    cmd.args(&spec.args)
        .stdin(if spec.stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Nie udało się uruchomić silnika mowy ({}): {e}", spec.program))?;
    let stdin = child.stdin.take();

    // Order lock acquisition (`state` -> `active_child`) to match `stop()`, so a
    // stop arriving around spawn can never miss this child.
    let stale_child = {
        let st = inner.state.lock().unwrap();
        if st.generation != my_gen {
            Some(child)
        } else {
            *inner.active_child.lock().unwrap() = Some(child);
            None
        }
    };
    if let Some(child) = stale_child {
        kill_process_tree(child);
        return Ok(());
    }
    if let (Some(mut pipe), Some(text)) = (stdin, spec.stdin) {
        let _ = pipe.write_all(text.as_bytes());
        drop(pipe);
    }

    loop {
        if started.elapsed() > Duration::from_secs(120) {
            if let Some(child) = inner.active_child.lock().unwrap().take() { kill_process_tree(child); }
            return Err("Przekroczono limit czasu silnika głosu. Spróbuj krótszej wypowiedzi.".into());
        }
        let done = {
            let mut active = inner.active_child.lock().unwrap();
            let Some(child) = active.as_mut() else {
                // Cleared and killed by `stop()`.
                return Ok(());
            };
            match child.try_wait() {
                Ok(Some(status)) => {
                    active.take();
                    Some(Ok(status))
                }
                Ok(None) => None,
                Err(e) => {
                    active.take();
                    Some(Err(e))
                }
            }
        };
        match done {
            Some(Ok(status)) if status.success() => return Ok(()),
            Some(Ok(status)) => {
                // Treat killed-by-stop as normal completion.
                if inner.state.lock().unwrap().generation != my_gen {
                    return Ok(());
                }
                return Err(format!("Silnik mowy zakończył się błędem ({status})"));
            }
            Some(Err(e)) => return Err(format!("Błąd oczekiwania na silnik mowy: {e}")),
            None => thread::sleep(Duration::from_millis(25)),
        }
    }
}

pub(super) fn kill_process_tree(mut child: Child) {
    if let Ok(Some(_)) = child.try_wait() {
        return;
    }
    #[cfg(unix)]
    {
        // SAFETY: `process_group(0)` made this unreaped child its own group leader.
        unsafe { libc::killpg(child.id() as i32, libc::SIGKILL) };
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill.exe")
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .creation_flags(0x0800_0000)
            .output();
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub fn emit_speaking<R: tauri::Runtime>(app: &AppHandle<R>, state: &'static str, text: &str) {
    let _ = app.emit_to(
        "main",
        SPEAKING_EVENT,
        SpeakingEvent {
            state,
            text: text.to_string(),
        },
    );
}

/// Rust entry point allowing any backend module (e.g. automations or workflow
/// notify hooks) to ring the user with the incoming-call UI.
pub fn emit_incoming_call<R: tauri::Runtime>(app: &AppHandle<R>, call: IncomingCall) {
    // A paired phone may pick it up too (remote.rs `pendingCalls`).
    if let Some(pending) = app.try_state::<crate::remote::PendingCalls>() {
        pending.push(crate::remote::PendingCall {
            id: call.id.clone(),
            agent: call.agent.clone(),
            title: call.title.clone(),
            reason: call.reason.clone(),
            project: call.cwd.clone(),
            initial_prompt: call.initial_prompt.clone(),
            ts: crate::remote::now(),
        });
    }
    let _ = app.emit_to("main", CALL_INCOMING_EVENT, call);
}

/// Queues `text` to be spoken by Reverb-TTS (if ready) or the system voice and
/// returns immediately. Playback lifecycle arrives on `voice://speaking`.
#[tauri::command]
pub fn voice_speak(app: AppHandle, text: String) -> Result<(), String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err(tr!("Desk jest zablokowany", "Desk is locked").into());
    }
    app.state::<Tts>().speak(&app, text)
}

/// Immediately stops active speech and drops all queued utterances.
#[tauri::command]
pub fn voice_speak_stop(app: AppHandle) {
    app.state::<Tts>().stop();
}

fn validate_text_field(
    field: &str,
    value: &str,
    max_chars: usize,
    allow_newline: bool,
) -> Result<(), String> {
    if value.chars().count() > max_chars {
        return Err(format!("Pole {field} przekracza limit {max_chars} znaków."));
    }
    if value
        .chars()
        .any(|c| c.is_control() && !(allow_newline && c == '\n'))
    {
        return Err(format!("Pole {field} zawiera niedozwolone znaki sterujące."));
    }
    Ok(())
}

/// Validates field caps, control characters, and optional `cwd` against the
/// user's known projects (canonicalized exact directory match).
pub fn validate_incoming_call(
    mut call: IncomingCall,
    allowed_projects: &[PathBuf],
) -> Result<IncomingCall, String> {
    if call.id.trim().is_empty() || call.agent.trim().is_empty() || call.title.trim().is_empty() {
        return Err("Nieprawidłowe dane połączenia".into());
    }
    validate_text_field("id", &call.id, MAX_CALL_SHORT_FIELD_CHARS, false)?;
    validate_text_field("agent", &call.agent, MAX_CALL_SHORT_FIELD_CHARS, false)?;
    validate_text_field("title", &call.title, MAX_CALL_SHORT_FIELD_CHARS, false)?;
    if let Some(subtitle) = call.subtitle.as_deref() {
        validate_text_field("subtitle", subtitle, MAX_CALL_TEXT_FIELD_CHARS, false)?;
    }
    validate_text_field("reason", &call.reason, MAX_CALL_TEXT_FIELD_CHARS, false)?;
    if let Some(prompt) = call.initial_prompt.as_deref() {
        validate_text_field("initialPrompt", prompt, MAX_CALL_PROMPT_CHARS, true)?;
    }
    if let Some(workflow_id) = call.workflow_id.as_deref() {
        validate_text_field("workflowId", workflow_id, MAX_CALL_SHORT_FIELD_CHARS, false)?;
    }
    if let Some(raw_cwd) = call.cwd.as_deref() {
        validate_text_field("cwd", raw_cwd, MAX_CALL_PROMPT_CHARS, false)?;
        let raw_path = Path::new(raw_cwd);
        if !raw_path.is_absolute() {
            return Err(
                "Nieprawidłowy katalog roboczy (cwd): wymagana jest ścieżka bezwzględna.".into(),
            );
        }
        let canon = raw_path
            .canonicalize()
            .ok()
            .filter(|p| p.is_dir())
            .ok_or_else(|| {
                "Nieprawidłowy katalog roboczy (cwd): katalog nie istnieje lub nie jest dostępny."
                    .to_string()
            })?;
        let allowed = allowed_projects
            .iter()
            .filter_map(|p| p.canonicalize().ok())
            .any(|p| p == canon);
        if !allowed {
            return Err(
                "Nieprawidłowy katalog roboczy (cwd): podany folder nie należy do znanych projektów."
                    .into(),
            );
        }
        call.cwd = Some(canon.to_string_lossy().into_owned());
    }
    Ok(call)
}

/// Emits an incoming-call event to the main window (Odbierz / Odrzuć UI).
#[tauri::command]
pub async fn voice_call_start(app: AppHandle, call: IncomingCall) -> Result<(), String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err(tr!("Desk jest zablokowany", "Desk is locked").into());
    }
    let validated = if call.cwd.is_some() {
        let (home, layout_path, workflow_projects) = crate::call_project_sources(&app);
        tauri::async_runtime::spawn_blocking(move || {
            let allowed = crate::known_project_paths(&home, &layout_path, workflow_projects);
            validate_incoming_call(call, &allowed)
        })
        .await
        .map_err(|e| e.to_string())??
    } else {
        validate_incoming_call(call, &[])?
    };
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err(tr!("Desk jest zablokowany", "Desk is locked").into());
    }
    emit_incoming_call(&app, validated);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_contains_every_real_helper_artifact_with_a_pinned_hash() {
        assert_eq!(REVERB_FILES.iter().map(|p| p.name).collect::<Vec<_>>(), vec!["Reverb-TTS-Q8_0.gguf", "mmproj-Reverb-TTS-F16.gguf"]);
        assert_eq!(REVERB_FILES.iter().map(|p| p.bytes).sum::<u64>(), 1_001_636_896);
        assert!(ReverbModel::is_pinned(REVERB_REV, &REVERB_FILES));
        let incomplete = [ReverbPart { name: "decoder.gguf", repo_path: "decoder.gguf", bytes: 42, sha256: None }];
        assert!(!ReverbModel::is_pinned(REVERB_REV, &incomplete));
    }

    #[test]
    fn ready_weights_without_a_helper_do_not_claim_reverb() {
        assert_eq!(engine_status(true, false, true, false, true), EngineStatus {
            engine: "system", reason: Some("helper_missing"),
        });
    }

    #[test]
    fn fallback_status_distinguishes_missing_weights_failed_start_and_platform() {
        assert_eq!(engine_status(true, true, false, false, true).reason, Some("weights_missing"));
        assert_eq!(engine_status(true, true, true, true, true).reason, Some("start_failed"));
        assert_eq!(engine_status(false, true, true, false, true).reason, Some("unsupported_platform"));
        assert_eq!(engine_status(true, false, false, false, false).engine, "unavailable");
        assert_eq!(engine_status(true, true, true, false, true), EngineStatus { engine: "reverb", reason: None });
    }

    #[test]
    fn wake_recognition_stays_muted_during_playback_and_its_audio_tail() {
        let tmp = tempfile::tempdir().unwrap();
        let tts = Tts { inner: Arc::new(test_inner(tmp.path())) };
        assert!(!tts.is_speaking());
        tts.inner.playback(true);
        assert!(tts.is_speaking());
        tts.inner.playback(false);
        assert!(tts.is_speaking());
        *tts.inner.playback_tail.lock().unwrap() = Some(Instant::now() - Duration::from_secs(1));
        assert!(!tts.is_speaking());
    }

    struct StubEngine {
        id: &'static str,
        available: bool,
    }

    impl TtsEngine for StubEngine {
        fn id(&self) -> &'static str {
            self.id
        }

        fn available(&self) -> bool {
            self.available
        }

        fn build_command(&self, text: &str) -> Result<SpeakCommand, String> {
            Ok(SpeakCommand {
                program: self.id.into(),
                args: vec![],
                stdin: Some(text.into()),
            })
        }
    }

    #[test]
    fn engine_selection_prefers_reverb_then_falls_back_to_system_or_errors() {
        let reverb_ok = StubEngine { id: "reverb", available: true };
        let reverb_no = StubEngine { id: "reverb", available: false };
        let sys_ok = StubEngine { id: "system", available: true };
        let sys_no = StubEngine { id: "system", available: false };

        assert_eq!(select_engine(&[&reverb_ok, &sys_ok]).unwrap().id(), "reverb");
        assert_eq!(select_engine(&[&reverb_no, &sys_ok]).unwrap().id(), "system");
        assert!(select_engine(&[&reverb_no, &sys_no]).is_err());
    }

    #[test]
    fn system_command_building_passes_text_via_stdin_without_shell_injection() {
        let hostile = "Cześć; rm -rf / $(whoami) `id` 'quoted' \"double\" --flag";
        let mac = build_system_command_with(Os::MacOs, hostile, None, |_| true).unwrap();
        assert_eq!(mac.program, "/usr/bin/say");
        assert_eq!(mac.args, vec!["-v", "Zosia", "-f", "-"]);
        assert_eq!(mac.stdin.as_deref(), Some(hostile));
        assert!(mac.args.iter().all(|a| !a.contains("whoami") && !a.contains("rm -rf")));

        let win_default = build_system_command_with(Os::Windows, hostile, None, |_| true).unwrap();
        assert_eq!(
            win_default.program,
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
        );
        assert_eq!(win_default.args[0], "-NoProfile");
        assert_eq!(win_default.args[1], "-NonInteractive");
        assert_eq!(win_default.args[2], "-Command");
        assert!(win_default.args[3].contains("System.Speech"));
        assert!(win_default.args[3].contains("[Console]::In.ReadToEnd()"));
        assert!(!win_default.args[3].contains("whoami"));
        assert!(!win_default.args[3].contains("rm -rf"));
        assert_eq!(win_default.stdin.as_deref(), Some(hostile));

        let win_custom =
            build_system_command_with(Os::Windows, hostile, Some(r"D:\WinRoot\"), |_| true)
                .unwrap();
        assert_eq!(
            win_custom.program,
            r"D:\WinRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
        );
        let win_bad_root =
            build_system_command_with(Os::Windows, hostile, Some(r"..\evil"), |_| true).unwrap();
        assert_eq!(
            win_bad_root.program,
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
        );
        let win_empty_root =
            build_system_command_with(Os::Windows, hostile, Some("  "), |_| true).unwrap();
        assert_eq!(
            win_empty_root.program,
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
        );

        let linux_usr = build_system_command_with(Os::Linux, hostile, None, |p| {
            p == Path::new("/usr/bin/espeak-ng") || p == Path::new("/usr/local/bin/espeak-ng")
        })
        .unwrap();
        assert_eq!(linux_usr.program, "/usr/bin/espeak-ng");
        assert_eq!(linux_usr.args, vec!["-v", "pl", "--stdin"]);
        assert_eq!(linux_usr.stdin.as_deref(), Some(hostile));
        assert!(linux_usr.args.iter().all(|a| !a.contains("rm -rf")));

        let linux_local = build_system_command_with(Os::Linux, hostile, None, |p| {
            p == Path::new("/usr/local/bin/espeak-ng")
        })
        .unwrap();
        assert_eq!(linux_local.program, "/usr/local/bin/espeak-ng");

        assert!(build_system_command_with(Os::Linux, hostile, None, |_| false).is_err());
        assert!(build_system_command_with(Os::Other, hostile, None, |_| true).is_err());

        // resolve_system_program requires the absolute binary to exist.
        assert_eq!(
            resolve_system_program(Os::MacOs, None, |p| p == Path::new("/usr/bin/say")),
            Some("/usr/bin/say".into())
        );
        assert!(resolve_system_program(Os::MacOs, None, |_| false).is_none());
        assert_eq!(
            resolve_system_program(Os::Windows, Some(r"E:\Windows"), |p| {
                p == Path::new(r"E:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe")
            }),
            Some(r"E:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe".into())
        );
        assert!(resolve_system_program(Os::Windows, Some(r"E:\Windows"), |_| false).is_none());
    }

    #[test]
    fn reverb_helper_candidates_follow_tauri_external_bin_convention() {
        let dir = Path::new("/Applications/Desk 2.app/Contents/MacOS");
        assert_eq!(
            reverb_helper_candidates(dir, Some("aarch64-apple-darwin"), false),
            vec![
                dir.join("reverb-tts-helper"),
                dir.join("reverb-tts-helper-aarch64-apple-darwin"),
            ]
        );
        assert_eq!(
            reverb_helper_candidates(dir, None, true),
            vec![dir.join("reverb-tts-helper.exe")]
        );
        assert_eq!(
            reverb_helper_candidates(dir, Some("x86_64-pc-windows-msvc"), true),
            vec![
                dir.join("reverb-tts-helper.exe"),
                dir.join("reverb-tts-helper-x86_64-pc-windows-msvc.exe"),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn reverb_helper_resolution_checks_only_bundle_dir_and_absolute_debug_override() {
        use std::os::unix::fs::{PermissionsExt, symlink};

        let tmp = tempfile::tempdir().unwrap();
        let exe_dir = tmp.path().join("bin");
        let other_dir = tmp.path().join("other");
        fs::create_dir_all(&exe_dir).unwrap();
        fs::create_dir_all(&other_dir).unwrap();

        let make_exec = |path: &Path| {
            fs::write(path, "#!/bin/sh\n").unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        };

        // Absent in bundle dir and no debug override -> None (never searches PATH/support dir).
        assert!(
            resolve_reverb_helper(Some(&exe_dir), Some("aarch64-apple-darwin"), None, false)
                .is_none()
        );

        // Relative override is ignored (no PATH lookup).
        assert!(
            resolve_reverb_helper(
                Some(&exe_dir),
                Some("aarch64-apple-darwin"),
                Some(std::ffi::OsStr::new("sh")),
                false,
            )
            .is_none()
        );

        // Non-executable file next to executable is ignored.
        let plain = exe_dir.join("reverb-tts-helper");
        fs::write(&plain, "not exec").unwrap();
        assert!(
            resolve_reverb_helper(Some(&exe_dir), Some("aarch64-apple-darwin"), None, false)
                .is_none()
        );

        // Target-triple sidecar next to executable is found.
        let suffixed = exe_dir.join("reverb-tts-helper-aarch64-apple-darwin");
        make_exec(&suffixed);
        assert_eq!(
            resolve_reverb_helper(Some(&exe_dir), Some("aarch64-apple-darwin"), None, false),
            Some(suffixed.clone())
        );

        // Plain sidecar next to executable takes priority when executable.
        fs::set_permissions(&plain, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            resolve_reverb_helper(Some(&exe_dir), Some("aarch64-apple-darwin"), None, false),
            Some(plain.clone())
        );

        // Symlink sidecar is rejected.
        fs::remove_file(&plain).unwrap();
        let target = other_dir.join("fake-helper");
        make_exec(&target);
        symlink(&target, &plain).unwrap();
        assert_eq!(
            resolve_reverb_helper(Some(&exe_dir), None, None, false),
            None
        );

        // Absolute executable override works when explicitly passed (debug builds only).
        assert_eq!(
            resolve_reverb_helper(
                Some(&exe_dir),
                None,
                Some(target.as_os_str()),
                false,
            ),
            Some(target)
        );
    }

    fn base_call() -> IncomingCall {
        IncomingCall {
            id: "c-1".into(),
            agent: "claude".into(),
            title: "Claude dzwoni".into(),
            subtitle: Some("acme-crm".into()),
            reason: "Migracja gotowa".into(),
            cwd: None,
            initial_prompt: Some("Linia 1\nLinia 2".into()),
            workflow_id: None,
        }
    }

    #[test]
    fn incoming_call_validation_enforces_project_cwd_and_canonicalizes() {
        let tmp = tempfile::tempdir().unwrap();
        let project = tmp.path().join("project");
        let sub = project.join("sub");
        let sibling = tmp.path().join("project-other");
        let workflow_dir = tmp.path().join("workflow-project");
        fs::create_dir_all(&sub).unwrap();
        fs::create_dir_all(&sibling).unwrap();
        fs::create_dir_all(&workflow_dir).unwrap();
        let allowed = vec![project.clone(), workflow_dir.clone()];

        // No cwd is permitted (frontend falls back to home folder in Read mode).
        assert!(validate_incoming_call(base_call(), &allowed).is_ok());

        // Known project cwd passes and is canonicalized.
        let mut ok_call = base_call();
        ok_call.cwd = Some(project.join(".").to_string_lossy().into_owned());
        let validated = validate_incoming_call(ok_call, &allowed).unwrap();
        assert_eq!(
            validated.cwd,
            Some(project.canonicalize().unwrap().to_string_lossy().into_owned())
        );

        // Saved workflow folder is accepted.
        let mut wf_call = base_call();
        wf_call.cwd = Some(workflow_dir.to_string_lossy().into_owned());
        assert!(validate_incoming_call(wf_call, &allowed).is_ok());

        // Symlink to a known project canonicalizes and passes.
        #[cfg(unix)]
        {
            let link = tmp.path().join("link-to-project");
            std::os::unix::fs::symlink(&project, &link).unwrap();
            let mut link_call = base_call();
            link_call.cwd = Some(link.to_string_lossy().into_owned());
            let validated = validate_incoming_call(link_call, &allowed).unwrap();
            assert_eq!(
                validated.cwd,
                Some(project.canonicalize().unwrap().to_string_lossy().into_owned())
            );
        }

        // Unknown, subdirectory, sibling, missing, empty, or relative cwd rejected.
        for bad in [
            sibling.to_string_lossy().into_owned(),
            sub.to_string_lossy().into_owned(),
            tmp.path().join("missing").to_string_lossy().into_owned(),
            String::new(),
            ".".into(),
        ] {
            let mut call = base_call();
            call.cwd = Some(bad.clone());
            let err = validate_incoming_call(call, &allowed).unwrap_err();
            assert!(err.contains("cwd"), "expected cwd error for {bad:?}: {err}");
        }
    }

    #[test]
    fn incoming_call_validation_enforces_length_caps_and_control_chars() {
        assert!(validate_incoming_call(base_call(), &[]).is_ok());

        // Exact boundary values pass.
        let mut edge = IncomingCall {
            id: "a".repeat(120),
            agent: "b".repeat(120),
            title: "c".repeat(120),
            subtitle: Some("d".repeat(300)),
            reason: "e".repeat(300),
            cwd: None,
            initial_prompt: Some(format!("{}\n{}", "f".repeat(2000), "g".repeat(1999))),
            workflow_id: Some("w".repeat(120)),
        };
        assert!(validate_incoming_call(edge.clone(), &[]).is_ok());

        // Over-limit values fail with Polish errors.
        edge.id = "a".repeat(121);
        assert!(validate_incoming_call(edge.clone(), &[]).unwrap_err().contains("limit 120"));
        edge = base_call();
        edge.agent = "b".repeat(121);
        assert!(validate_incoming_call(edge.clone(), &[]).unwrap_err().contains("limit 120"));
        edge = base_call();
        edge.title = "c".repeat(121);
        assert!(validate_incoming_call(edge.clone(), &[]).unwrap_err().contains("limit 120"));
        edge = base_call();
        edge.subtitle = Some("d".repeat(301));
        assert!(validate_incoming_call(edge.clone(), &[]).unwrap_err().contains("limit 300"));
        edge = base_call();
        edge.reason = "e".repeat(301);
        assert!(validate_incoming_call(edge.clone(), &[]).unwrap_err().contains("limit 300"));
        edge = base_call();
        edge.initial_prompt = Some("f".repeat(4001));
        assert!(validate_incoming_call(edge.clone(), &[]).unwrap_err().contains("limit 4000"));

        // Control chars rejected everywhere; only '\n' allowed in initialPrompt.
        for bad in ["ok\nbad", "ok\rbad", "ok\tbad", "ok\0bad", "ok\x1bbad"] {
            let mut call = base_call();
            call.title = bad.into();
            assert!(validate_incoming_call(call, &[]).unwrap_err().contains("sterujące"));

            let mut call = base_call();
            call.reason = bad.into();
            assert!(validate_incoming_call(call, &[]).unwrap_err().contains("sterujące"));
        }
        for bad in ["ok\rbad", "ok\tbad", "ok\0bad", "ok\x1bbad"] {
            let mut call = base_call();
            call.initial_prompt = Some(bad.into());
            assert!(validate_incoming_call(call, &[]).unwrap_err().contains("sterujące"));
        }
    }

    #[test]
    fn reverb_command_building_uses_polish_preset_and_stdin() {
        let hostile = "Test; $(touch /tmp/pwn) --voice=bad";
        let cmd = build_reverb_command(
            Path::new("/opt/desk/reverb-tts-helper"),
            Path::new("/data/reverb-tts-mlx-int4"),
            hostile,
        );
        assert_eq!(cmd.program, "/opt/desk/reverb-tts-helper");
        assert_eq!(
            cmd.args,
            vec![
                "--model-dir",
                "/data/reverb-tts-mlx-int4",
                "--language",
                "pl",
                "--voice",
                POLISH_VOICE_PRESET,
                "--stdin",
            ]
        );
        assert_eq!(cmd.stdin.as_deref(), Some(hostile));
    }

    const SMALL: [ReverbPart; 2] = [
        ReverbPart {
            name: "weights.pte",
            repo_path: "executorch/mlx/int8/weights.pte",
            bytes: 3,
            sha256: Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
        },
        ReverbPart {
            name: "tokenizer.json",
            repo_path: "tokenizer.json",
            bytes: 2,
            sha256: Some("769a4e6d0003189c7e96c5d9b7e810a0d11c3a12832527ec94b0f86d277f51ca"),
        },
    ];

    #[test]
    fn unpinned_reverb_manifest_is_never_ready_and_refuses_download() {
        let tmp = tempfile::tempdir().unwrap();
        let model = ReverbModel::new(tmp.path());
        assert!(!model.status(REVERB_REV, &REVERB_FILES).ready);
        let err = model
            .install(None, &REVERB_FILES, |_| Ok(&b"abc"[..]), |_| {})
            .unwrap_err();
        assert!(err.contains("SHA-256"));
        assert!(!model.dir.exists());
        assert_eq!(model.info_with(REVERB_REV, &REVERB_FILES).state, "error");
    }

    #[test]
    fn reverb_download_verifies_digest_length_and_publishes_atomically() {
        let tmp = tempfile::tempdir().unwrap();
        let model = ReverbModel::new(tmp.path());
        let rev = Some("0123456789abcdef0123456789abcdef01234567");

        for bad in [&b"ab"[..], &b"abcd"[..], &b"xyz"[..]] {
            assert!(model.install(rev, &SMALL, |_| Ok(bad), |_| {}).is_err());
            assert_eq!(fs::read_dir(&model.dir).unwrap().count(), 0);
        }

        let mut seen_urls = Vec::new();
        assert!(
            model
                .install(
                    rev,
                    &SMALL,
                    |url| {
                        seen_urls.push(url.to_string());
                        if url.ends_with("weights.pte") {
                            Ok(&b"abc"[..])
                        } else {
                            Err("offline".into())
                        }
                    },
                    |_| {}
                )
                .is_err()
        );
        assert!(seen_urls[0].starts_with(&format!("https://huggingface.co/{REVERB_HF_REPO}/resolve/")));

        let mut events = Vec::new();
        model
            .install(
                rev,
                &SMALL,
                |url| {
                    assert!(url.ends_with("tokenizer.json"), "good part should be skipped: {url}");
                    assert!(model.status(rev, &SMALL).downloading);
                    Ok(&b"xy"[..])
                },
                |p| events.push(p.downloaded_bytes),
            )
            .unwrap();
        assert_eq!(events, vec![3, 3, 5, 5]);
        assert!(ReverbModel::new(tmp.path()).status(rev, &SMALL).ready);
    }

    #[test]
    fn reverb_cancel_discards_temp_file_without_setting_error() {
        let tmp = tempfile::tempdir().unwrap();
        let model = ReverbModel::new(tmp.path());
        let rev = Some("0123456789abcdef0123456789abcdef01234567");
        let err = model
            .install(
                rev,
                &SMALL,
                |_| {
                    model.cancel();
                    Ok(&b"abc"[..])
                },
                |_| {},
            )
            .unwrap_err();
        assert!(err.ends_with(CANCELLED));
        assert_eq!(fs::read_dir(&model.dir).unwrap().count(), 0);
        assert!(model.error.lock().unwrap().is_none());
    }

    #[test]
    fn speaking_and_incoming_call_payload_shapes_match_frontend() {
        let ev = serde_json::to_value(SpeakingEvent {
            state: "start",
            text: "Cześć".into(),
        })
        .unwrap();
        assert_eq!(ev, serde_json::json!({ "state": "start", "text": "Cześć" }));

        let call = serde_json::to_value(IncomingCall {
            id: "c-1".into(),
            agent: "claude".into(),
            title: "Claude dzwoni".into(),
            subtitle: Some("acme-crm".into()),
            reason: "Migracja gotowa".into(),
            cwd: None,
            initial_prompt: Some("Sprawdź".into()),
            workflow_id: None,
        })
        .unwrap();
        assert_eq!(call["id"], "c-1");
        assert_eq!(call["initialPrompt"], "Sprawdź");
        assert!(call.get("cwd").is_none());
    }

    fn test_inner(tmp: &Path) -> Inner {
        Inner {
            state: Mutex::new(QueueState {
                queue: VecDeque::new(),
                generation: 0,
                worker_started: false,
            }),
            cv: Condvar::new(),
            active_child: Mutex::new(None),
            reverb: ReverbEngine::new(Arc::new(ReverbModel::new(tmp))),
            system: SystemEngine::default(),
            reverb_failed: AtomicBool::new(false),
            speaking: AtomicBool::new(false),
            playback_tail: Mutex::new(None),
            helper_control: Arc::default(),
            shutdown: AtomicBool::new(false),
        }
    }

    #[test]
    fn cancelled_utterance_emits_no_speaking_start_or_end() {
        let tmp = tempfile::tempdir().unwrap();
        let inner = test_inner(tmp.path());
        let cmd = SpeakCommand {
            program: "stub".into(),
            args: vec![],
            stdin: Some("hi".into()),
        };

        // Already cancelled before build runs: nothing is built, run, or emitted.
        let stale_gen = inner.state.lock().unwrap().generation;
        inner.stop();
        let mut events = Vec::new();
        let mut ran = false;
        let mut built = false;
        let mut errors = Vec::new();
        process_utterance(
            &inner,
            stale_gen,
            "stale",
            || {
                built = true;
                Ok(cmd.clone())
            },
            |_, _, _| {
                ran = true;
                Ok(())
            },
            |state, text| events.push((state, text.to_string())),
            |e| errors.push(e),
        );
        assert!(!built && !ran);
        assert!(events.is_empty());
        assert!(errors.is_empty());

        // Cancelled while building the command: no start/end and no run.
        let my_gen = inner.state.lock().unwrap().generation;
        process_utterance(
            &inner,
            my_gen,
            "mid-build",
            || {
                inner.stop();
                Ok(cmd.clone())
            },
            |_, _, _| {
                ran = true;
                Ok(())
            },
            |state, text| events.push((state, text.to_string())),
            |e| errors.push(e),
        );
        assert!(!ran);
        assert!(events.is_empty());
        assert!(errors.is_empty());

        // Cancelled while building and returning an error: error is suppressed too.
        let my_gen = inner.state.lock().unwrap().generation;
        process_utterance(
            &inner,
            my_gen,
            "mid-build-err",
            || {
                inner.stop();
                Err("boom".into())
            },
            |_, _, _| {
                ran = true;
                Ok(())
            },
            |state, text| events.push((state, text.to_string())),
            |e| errors.push(e),
        );
        assert!(!ran);
        assert!(events.is_empty());
        assert!(errors.is_empty());

        // Cancelled during playback: end is not emitted for the stale generation.
        let my_gen = inner.state.lock().unwrap().generation;
        process_utterance(
            &inner,
            my_gen,
            "mid-run",
            || Ok(cmd.clone()),
            |inner, _, _| {
                inner.stop();
                Err("killed".into())
            },
            |state, text| events.push((state, text.to_string())),
            |e| errors.push(e),
        );
        assert_eq!(events, vec![("start", "mid-run".to_string())]);
        assert!(errors.is_empty());

        // Uncancelled utterance emits start then end.
        events.clear();
        let my_gen = inner.state.lock().unwrap().generation;
        process_utterance(
            &inner,
            my_gen,
            "ok",
            || Ok(cmd),
            |_, _, _| Ok(()),
            |state, text| events.push((state, text.to_string())),
            |e| errors.push(e),
        );
        assert_eq!(
            events,
            vec![
                ("start", "ok".to_string()),
                ("end", "ok".to_string()),
            ]
        );
        assert!(errors.is_empty());
    }

    #[test]
    fn reverb_ready_cache_avoids_hashing_and_ignores_stale_checks() {
        let tmp = tempfile::tempdir().unwrap();
        let model = ReverbModel::new(tmp.path());
        let rev = Some("0123456789abcdef0123456789abcdef01234567");

        // Unknown until checked off the main thread; ready() falls back to false.
        assert_eq!(model.cached_ready(), None);
        assert!(!model.ready());

        // Write valid files without refreshing the cache: ready() must stay false.
        fs::create_dir_all(&model.dir).unwrap();
        fs::write(model.dir.join("weights.pte"), b"abc").unwrap();
        fs::write(model.dir.join("tokenizer.json"), b"xy").unwrap();
        assert_eq!(model.cached_ready(), None);
        assert!(!model.ready());

        // Checking status populates the cache.
        assert!(model.status(rev, &SMALL).ready);
        assert_eq!(model.cached_ready(), Some(true));
        assert!(model.ready());

        // A stale check started before an authoritative update cannot overwrite it.
        let stale_epoch = model.begin_ready_check();
        model.set_ready_authoritative(true);
        model.finish_ready_check(stale_epoch, false);
        assert_eq!(model.cached_ready(), Some(true));
        assert!(model.ready());

        // A fresh check sees missing files and updates the cache to false.
        fs::remove_file(model.dir.join("weights.pte")).unwrap();
        assert!(!model.status(rev, &SMALL).ready);
        assert_eq!(model.cached_ready(), Some(false));
        assert!(!model.ready());

        // refresh_ready() populates the cache against the real manifest too.
        let fresh = ReverbModel::new(tmp.path());
        assert_eq!(fresh.cached_ready(), None);
        assert!(!fresh.refresh_ready());
        assert_eq!(fresh.cached_ready(), Some(false));
        assert!(!fresh.ready());
    }

    #[test]
    fn reverb_begin_download_is_atomic_and_reports_existing_progress() {
        let tmp = tempfile::tempdir().unwrap();
        let model = Arc::new(ReverbModel::new(tmp.path()));
        let rev = Some("0123456789abcdef0123456789abcdef01234567");
        model.inflight.store(3, Ordering::Release);

        // Race 8 callers at a barrier before any thread takes the install mutex.
        let barrier = Arc::new(std::sync::Barrier::new(8));
        let spawns = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let events = Arc::new(Mutex::new(Vec::new()));
        let held_guard = Arc::new(Mutex::new(None));
        let mut handles = Vec::new();
        for _ in 0..8 {
            let model = Arc::clone(&model);
            let barrier = Arc::clone(&barrier);
            let spawns = Arc::clone(&spawns);
            let events = Arc::clone(&events);
            let held_guard = Arc::clone(&held_guard);
            handles.push(thread::spawn(move || {
                barrier.wait();
                begin_reverb_download(
                    &model,
                    rev,
                    &SMALL,
                    |guard| {
                        spawns.fetch_add(1, Ordering::AcqRel);
                        *held_guard.lock().unwrap() = Some(guard);
                        Ok(())
                    },
                    |ev| events.lock().unwrap().push(ev),
                )
            }));
        }
        for h in handles {
            assert!(h.join().unwrap().is_ok());
        }
        assert_eq!(spawns.load(Ordering::Acquire), 1);
        assert!(model.status(rev, &SMALL).downloading);
        let events = events.lock().unwrap();
        assert_eq!(events.len(), 7);
        for ev in events.iter() {
            assert_eq!(ev.model_id, MODEL_ID);
            assert_eq!(ev.downloaded_bytes, 3);
            assert_eq!(ev.total_bytes, 5);
            assert_eq!(ev.percent, 60);
            assert!(!ev.done);
            assert!(ev.error.is_none());
        }
        drop(events);

        // Dropping the guard releases the flag so a later download can start.
        let g = held_guard.lock().unwrap().take();
        drop(g);
        assert!(!model.status(rev, &SMALL).downloading);

        // Spawn failure also clears the flag.
        let err = begin_reverb_download(
            &model,
            rev,
            &SMALL,
            |_guard| Err("spawn failed".into()),
            |_| panic!("should not emit duplicate-progress event"),
        )
        .unwrap_err();
        assert_eq!(err, "spawn failed");
        assert!(!model.status(rev, &SMALL).downloading);
    }

    #[test]
    fn reverb_cancel_before_install_starts_is_preserved() {
        let tmp = tempfile::tempdir().unwrap();
        let model = Arc::new(ReverbModel::new(tmp.path()));
        let rev = Some("0123456789abcdef0123456789abcdef01234567");

        // Starting clears any stale cancel flag before the thread runs.
        model.cancel();
        assert!(model.is_cancelled());
        let guard = model.try_begin_download().unwrap();
        assert!(!model.is_cancelled());

        // Cancelling before install() acquires the lock must not be wiped by install().
        model.cancel();
        let mut fetched = false;
        let err = model
            .install(
                rev,
                &SMALL,
                |_| {
                    fetched = true;
                    Ok(&b"abc"[..])
                },
                |_| {},
            )
            .unwrap_err();
        assert!(err.ends_with(CANCELLED));
        assert!(!fetched);
        assert!(model.error.lock().unwrap().is_none());
        drop(guard);

        // Starting a fresh download resets cancel so it can succeed.
        let guard = model.try_begin_download().unwrap();
        assert!(!model.is_cancelled());
        model
            .install(
                rev,
                &SMALL,
                |url| {
                    if url.ends_with("weights.pte") {
                        Ok(&b"abc"[..])
                    } else {
                        Ok(&b"xy"[..])
                    }
                },
                |_| {},
            )
            .unwrap();
        drop(guard);
        assert!(model.ready());
    }
}
