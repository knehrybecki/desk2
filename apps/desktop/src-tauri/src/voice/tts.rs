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
use super::model::{Cancellable, DownloadEvent, ModelInfo, Progress, percent};
use super::reverb_download::{self, Range, Response};
use super::zonos3_model::{
    DEFAULT_ZONOS3_VOICE, ZONOS3_MODEL_ID, Zonos3Model, find_zonos3_helper, normalize_voice,
};
use super::zonos3_session::{Zonos3Control, Zonos3Session};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sherpa_rs::{
    OnnxConfig,
    tts::{CommonTtsConfig, VitsTts, VitsTtsConfig},
};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Stdio},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Emitter, Manager};
use tempfile::NamedTempFile;

pub const MODEL_ID: &str = "reverb";
pub const MODEL_NAME: &str = "Reverb-TTS";
pub const MODEL_KIND: &str = "głos agentów";
pub const PIPER_MODEL_ID: &str = "piper-pl";
pub const PIPER_MODEL_NAME: &str = "Piper PL (Gosia)";
pub const PIPER_MODEL_KIND: &str = "głos agentów · MIT";
const PIPER_ARCHIVE_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-pl_PL-gosia-medium.tar.bz2";
const PIPER_ARCHIVE_BYTES: u64 = 67_211_182;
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
    /// This build can run Reverb at all, whichever engine speaks now.
    pub reverb: bool,
    /// This build can run ZONOS3-Mini at all, whichever engine speaks now.
    pub zonos3: bool,
    /// Selected synthetic Polish ZONOS3-Mini voice (`"piotr"`, `"marek"`, `"anna"`, `"kasia"`).
    pub voice: &'static str,
}

#[allow(clippy::too_many_arguments)]
fn resolve_engine_status(
    configured: &str,
    voice: &'static str,
    zonos3_helper: bool,
    zonos3_weights: bool,
    zonos3_failed: bool,
    mac: bool,
    reverb_helper: bool,
    reverb_weights: bool,
    reverb_failed: bool,
    piper_ready: bool,
    system_ready: bool,
) -> EngineStatus {
    let reverb_supported = mac && reverb_helper;
    let reverb_ready = reverb_supported && reverb_weights && !reverb_failed;
    let zonos3_ready = zonos3_helper && zonos3_weights && !zonos3_failed;
    let fallback_engine = |allow_reverb: bool, allow_zonos3: bool| -> &'static str {
        if allow_zonos3 && zonos3_ready {
            ZONOS3_MODEL_ID
        } else if allow_reverb && reverb_ready {
            MODEL_ID
        } else if piper_ready {
            PIPER_MODEL_ID
        } else if system_ready {
            "system"
        } else {
            "unavailable"
        }
    };
    let (engine, reason) = match configured.trim().to_ascii_lowercase().as_str() {
        "reverb" => {
            if !mac {
                (fallback_engine(false, true), Some("unsupported_platform"))
            } else if !reverb_helper {
                (fallback_engine(false, true), Some("helper_missing"))
            } else if !reverb_weights {
                (fallback_engine(false, true), Some("weights_missing"))
            } else if reverb_failed {
                (fallback_engine(false, true), Some("start_failed"))
            } else {
                (MODEL_ID, None)
            }
        }
        "piper" | "piper-pl" => {
            if piper_ready {
                (PIPER_MODEL_ID, None)
            } else {
                (
                    if system_ready { "system" } else { "unavailable" },
                    Some("weights_missing"),
                )
            }
        }
        _ => {
            // Default local voice across macOS, Windows, and Linux is ZONOS3-Mini ("piotr").
            // While weights are missing or the helper failed, fall back to the previous voice
            // while keeping `reason` populated so the user sees why.
            if !zonos3_helper {
                (fallback_engine(true, false), Some("helper_missing"))
            } else if !zonos3_weights {
                (fallback_engine(true, false), Some("weights_missing"))
            } else if zonos3_failed {
                (fallback_engine(true, false), Some("start_failed"))
            } else {
                (ZONOS3_MODEL_ID, None)
            }
        }
    };
    EngineStatus {
        engine,
        reason,
        reverb: reverb_supported,
        zonos3: zonos3_helper,
        voice,
    }
}

#[cfg(test)]
fn engine_status(supported: bool, helper: bool, weights: bool, failed: bool, system: bool) -> EngineStatus {
    resolve_engine_status("reverb", DEFAULT_ZONOS3_VOICE, false, false, false, supported, helper, weights, failed, false, system)
}

#[cfg(test)]
fn with_piper(reverb: EngineStatus, piper: bool) -> EngineStatus {
    if reverb.engine == "reverb" || !piper {
        return reverb;
    }
    EngineStatus {
        engine: PIPER_MODEL_ID,
        reason: None,
        reverb: reverb.reverb,
        zonos3: reverb.zonos3,
        voice: reverb.voice,
    }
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
            "Brak silnika mowy. Zainstaluj espeak-ng (np. apt install espeak-ng) lub pobierz Piper PL.",
            "No speech engine found. Install espeak-ng (e.g. apt install espeak-ng) or download Piper PL."
        )
        .into(),
        Os::Windows => tr!(
            "Brak dostępnego silnika mowy. Pobierz Piper PL lub sprawdź głos systemowy.",
            "No speech engine available. Download Piper PL or check the system voice."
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
const LINUX_TTS_PATHS: [&str; 6] = [
    "/usr/bin/espeak-ng",
    "/usr/local/bin/espeak-ng",
    "/usr/bin/espeak",
    "/usr/local/bin/espeak",
    "/usr/bin/spd-say",
    "/usr/local/bin/spd-say",
];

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

pub(super) fn is_executable_file(path: &Path) -> bool {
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

pub(super) fn is_regular_executable_file(path: &Path) -> bool {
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

fn linux_tts_path(exists: impl Fn(&Path) -> bool) -> Option<&'static str> {
    LINUX_TTS_PATHS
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
        Os::Linux => linux_tts_path(exists).map(Into::into),
        Os::Other => None,
    }
}

fn system_args(os: Os, program: &str) -> Result<Vec<String>, String> {
    match os {
        Os::MacOs => Ok(vec!["-v".into(), "Zosia".into(), "-f".into(), "-".into()]),
        Os::Windows => Ok(vec![
            "-NoProfile".into(),
            "-NonInteractive".into(),
            "-Command".into(),
            WINDOWS_SAPI_SCRIPT.into(),
        ]),
        Os::Linux => {
            if program.ends_with("/spd-say") {
                Ok(vec!["-l".into(), "pl".into(), "-w".into(), "-e".into()])
            } else {
                Ok(vec!["-v".into(), "pl".into(), "--stdin".into()])
            }
        }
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
    let program: String = match os {
        Os::MacOs => MACOS_SAY_PATH.into(),
        Os::Windows => windows_powershell_path(system_root),
        Os::Linux => linux_tts_path(exists)
            .ok_or_else(|| missing_engine_error(os))?
            .into(),
        Os::Other => return Err(missing_engine_error(os)),
    };
    let args = system_args(os, &program)?;
    Ok(SpeakCommand {
        program,
        args,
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
        let args = system_args(self.os, &program)?;
        Ok(SpeakCommand {
            program,
            args,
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
        self.info_with_support(REVERB_REV, &REVERB_FILES, cfg!(target_os = "macos"))
    }

    #[cfg_attr(not(test), allow(dead_code))]
    fn info_with(&self, rev: Option<&str>, files: &[ReverbPart]) -> ModelInfo {
        self.info_with_support(rev, files, cfg!(target_os = "macos"))
    }

    fn info_with_support(&self, rev: Option<&str>, files: &[ReverbPart], supported: bool) -> ModelInfo {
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
            recommended: supported,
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

/// Lightweight cross-platform Polish neural TTS (MIT license, sherpa-onnx VITS/Piper).
pub struct PiperModel {
    dir: PathBuf,
    download: Mutex<()>,
    downloading: AtomicBool,
    cancel: AtomicBool,
    inflight: AtomicU64,
    error: Mutex<Option<String>>,
}

impl PiperModel {
    pub fn new(support: &Path) -> Self {
        Self {
            dir: support.join("voice").join("vits-piper-pl_PL-gosia-medium"),
            download: Mutex::new(()),
            downloading: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            inflight: AtomicU64::new(0),
            error: Mutex::default(),
        }
    }

    pub fn paths(&self) -> (String, String, String) {
        (
            self.dir.join("pl_PL-gosia-medium.onnx").to_string_lossy().into_owned(),
            self.dir.join("tokens.txt").to_string_lossy().into_owned(),
            self.dir.join("espeak-ng-data").to_string_lossy().into_owned(),
        )
    }

    fn files_present_in(dir: &Path) -> bool {
        let model_ok = dir
            .join("pl_PL-gosia-medium.onnx")
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 10_000_000);
        let tokens_ok = dir.join("tokens.txt").is_file();
        let data_ok = dir.join("espeak-ng-data").join("phontab").is_file();
        model_ok && tokens_ok && data_ok
    }

    pub fn ready(&self) -> bool {
        Self::files_present_in(&self.dir)
    }

    pub fn refresh_ready(&self) -> bool {
        self.ready()
    }

    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Release);
    }

    #[cfg(test)]
    pub(crate) fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Acquire)
    }

    pub fn model_info(&self) -> ModelInfo {
        let ready = self.ready();
        let downloading =
            self.downloading.load(Ordering::Acquire) || self.download.try_lock().is_err();
        let error = self.error.lock().unwrap().clone();
        let (state, progress) = if ready {
            ("ready", 100)
        } else if downloading {
            let bytes = self.inflight.load(Ordering::Acquire);
            ("downloading", percent(bytes, PIPER_ARCHIVE_BYTES).min(99))
        } else if error.is_some() {
            ("error", 0)
        } else {
            ("missing", 0)
        };
        ModelInfo {
            id: PIPER_MODEL_ID,
            name: PIPER_MODEL_NAME,
            kind: PIPER_MODEL_KIND,
            size_bytes: PIPER_ARCHIVE_BYTES,
            recommended: true,
            state,
            progress,
            error,
        }
    }

    fn install(&self, mut emit: impl FnMut(Progress)) -> Result<(), String> {
        let _guard = self
            .download
            .try_lock()
            .map_err(|_| "Piper PL download already in progress")?;
        self.cancel.store(false, Ordering::Release);
        *self.error.lock().unwrap() = None;
        let result = self.fetch_and_extract(&mut emit);
        self.inflight.store(0, Ordering::Release);
        if let Err(e) = &result
            && !e.ends_with(CANCELLED)
        {
            *self.error.lock().unwrap() = Some(e.clone());
        }
        result
    }

    fn fetch_and_extract(&self, emit: &mut impl FnMut(Progress)) -> Result<(), String> {
        if self.ready() {
            return Ok(());
        }
        let parent = self
            .dir
            .parent()
            .ok_or_else(|| "Nieprawidłowa ścieżka modelu Piper PL".to_string())?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;

        let client = ureq::AgentBuilder::new()
            .https_only(true)
            .timeout_connect(Duration::from_secs(20))
            .timeout_read(Duration::from_secs(60))
            .build();
        let resp = client
            .get(PIPER_ARCHIVE_URL)
            .call()
            .map_err(|e| format!("Pobieranie Piper PL: {e}"))?;
        let total_bytes = resp
            .header("Content-Length")
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&n| n > 0)
            .unwrap_or(PIPER_ARCHIVE_BYTES);

        let mut tmp = NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
        let mut reader = Cancellable(resp.into_reader(), &self.cancel);
        let mut buf = vec![0u8; 128 * 1024];
        let mut downloaded: u64 = 0;
        let mut reported: u64 = 0;
        loop {
            let n = reader
                .read(&mut buf)
                .map_err(|e| format!("Piper PL: {e}"))?;
            if n == 0 {
                break;
            }
            tmp.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            downloaded += n as u64;
            if downloaded - reported >= 512 * 1024 {
                self.inflight.store(downloaded, Ordering::Release);
                emit(Progress {
                    downloaded_bytes: downloaded.min(total_bytes),
                    total_bytes,
                });
                reported = downloaded;
            }
        }
        tmp.flush().map_err(|e| e.to_string())?;
        if self.cancel.load(Ordering::Acquire) {
            return Err(CANCELLED.into());
        }
        self.inflight.store(total_bytes, Ordering::Release);
        emit(Progress {
            downloaded_bytes: total_bytes.saturating_sub(1),
            total_bytes,
        });

        let staging = parent.join(format!(
            ".piper-staging-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&staging);
        fs::create_dir_all(&staging).map_err(|e| e.to_string())?;

        if let Err(err) = extract_tar_bz2_strip1(tmp.path(), &staging) {
            let _ = fs::remove_dir_all(&staging);
            return Err(err);
        }
        if !Self::files_present_in(&staging) {
            let _ = fs::remove_dir_all(&staging);
            return Err("Rozpakowane archiwum Piper PL jest niekompletne".into());
        }
        if self.dir.exists() {
            let _ = fs::remove_dir_all(&self.dir);
        }
        fs::rename(&staging, &self.dir).map_err(|e| {
            let _ = fs::remove_dir_all(&staging);
            format!("Zapis modelu Piper PL: {e}")
        })?;
        Ok(())
    }
}

/// Extracts a `.tar.bz2` archive into `dest`, stripping one leading path
/// component (`--strip-components=1`) in pure Rust + bundled static libbz2 so
/// minimal Linux/Windows/macOS systems never depend on external `tar` or `bzip2`.
fn extract_tar_bz2_strip1(archive_path: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|e| {
        tr!(
            format!("Nie udało się otworzyć archiwum Piper PL: {e}"),
            format!("Could not open Piper PL archive: {e}")
        )
    })?;
    let decoder = bzip2::read::BzDecoder::new(io::BufReader::new(file));
    let mut archive = tar::Archive::new(decoder);
    let entries = archive.entries().map_err(|e| {
        tr!(
            format!("Nie udało się odczytać archiwum Piper PL: {e}"),
            format!("Could not read Piper PL archive: {e}")
        )
    })?;
    for entry in entries {
        let mut entry = entry.map_err(|e| {
            tr!(
                format!("Uszkodzone archiwum Piper PL: {e}"),
                format!("Corrupted Piper PL archive: {e}")
            )
        })?;
        let rel_path = {
            let raw = entry.path().map_err(|e| {
                tr!(
                    format!("Nieprawidłowa ścieżka w archiwum Piper PL: {e}"),
                    format!("Invalid path in Piper PL archive: {e}")
                )
            })?;
            let mut comps = raw.components();
            let Some(first) = comps.next() else {
                continue;
            };
            if !matches!(first, std::path::Component::Normal(_)) {
                return Err(tr!(
                    "Niebezpieczna ścieżka w archiwum Piper PL",
                    "Unsafe path in Piper PL archive"
                )
                .into());
            }
            let mut stripped = PathBuf::new();
            for comp in comps {
                match comp {
                    std::path::Component::Normal(part) => stripped.push(part),
                    std::path::Component::CurDir => {}
                    _ => {
                        return Err(tr!(
                            "Niebezpieczna ścieżka w archiwum Piper PL",
                            "Unsafe path in Piper PL archive"
                        )
                        .into());
                    }
                }
            }
            if stripped.as_os_str().is_empty() {
                continue;
            }
            stripped
        };
        let target = dest.join(rel_path);
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
        } else if kind.is_file() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut out = File::create(&target).map_err(|e| e.to_string())?;
            io::copy(&mut entry, &mut out).map_err(|e| {
                tr!(
                    format!("Rozpakowanie Piper PL nie powiodło się: {e}"),
                    format!("Failed to extract Piper PL archive: {e}")
                )
            })?;
        }
    }
    Ok(())
}

pub(crate) fn start_piper_download(app: &AppHandle) -> Result<(), String> {
    let model = app.state::<Arc<PiperModel>>().inner().clone();
    if model
        .downloading
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Ok(());
    }
    let handle = app.clone();
    let worker_model = Arc::clone(&model);
    thread::Builder::new()
        .name("voice-piper-download".into())
        .spawn(move || {
            let result = worker_model.install(|p| {
                super::model::emit_download(
                    &handle,
                    DownloadEvent {
                        model_id: PIPER_MODEL_ID,
                        downloaded_bytes: p.downloaded_bytes,
                        total_bytes: p.total_bytes,
                        percent: percent(p.downloaded_bytes, p.total_bytes).min(99),
                        done: false,
                        error: None,
                    },
                );
            });
            worker_model.downloading.store(false, Ordering::Release);
            let (downloaded_bytes, error) = match result {
                Ok(()) => (PIPER_ARCHIVE_BYTES, None),
                Err(e) => (0, Some(e)),
            };
            super::model::emit_download(
                &handle,
                DownloadEvent {
                    model_id: PIPER_MODEL_ID,
                    downloaded_bytes,
                    total_bytes: PIPER_ARCHIVE_BYTES,
                    percent: percent(downloaded_bytes, PIPER_ARCHIVE_BYTES),
                    done: true,
                    error,
                },
            );
            if downloaded_bytes == PIPER_ARCHIVE_BYTES {
                let tts = handle.state::<Tts>();
                tts.inner.piper_failed.store(false, Ordering::Release);
                let _ = handle.emit_to("main", "voice://engine", tts.status());
            }
        })
        .map_err(|e| {
            model.downloading.store(false, Ordering::Release);
            e.to_string()
        })?;
    Ok(())
}

struct QueueState {
    queue: VecDeque<(String, Option<String>)>,
    generation: u64,
    worker_started: bool,
}

struct Inner {
    support: PathBuf,
    state: Mutex<QueueState>,
    cv: Condvar,
    active_child: Mutex<Option<Child>>,
    zonos3: Arc<Zonos3Model>,
    reverb: ReverbEngine,
    piper: Arc<PiperModel>,
    system: SystemEngine,
    reverb_failed: AtomicBool,
    piper_failed: AtomicBool,
    zonos3_failed: AtomicBool,
    speaking: AtomicBool,
    hushed: Arc<AtomicBool>,
    external_speaking: AtomicBool,
    played: Arc<Mutex<crate::remote_audio::cut_in::Played>>,
    recent_spoken: Mutex<VecDeque<Vec<String>>>,
    playback_tail: Mutex<Option<Instant>>,
    configured_engine: Mutex<String>,
    configured_voice: Mutex<&'static str>,
    helper_control: Arc<super::reverb_session::Control>,
    remote_helper_control: Arc<super::reverb_session::Control>,
    remote_helper: Mutex<super::reverb_session::Session>,
    zonos3_control: Arc<Zonos3Control>,
    remote_zonos3_control: Arc<Zonos3Control>,
    remote_zonos3: Mutex<Zonos3Session>,
    /// Call id currently owning remote TTS, so ending another call never cancels it.
    active_remote_call: Mutex<Option<String>>,
    worker_handle: Mutex<Option<thread::JoinHandle<()>>>,
    shutdown: AtomicBool,
}

impl Inner {
    fn is_current(&self, generation: u64) -> bool {
        self.state.lock().unwrap().generation == generation
    }

    fn zonos3_available(&self) -> bool {
        find_zonos3_helper().is_some()
            && self.zonos3.ready()
            && !self.zonos3_failed.load(Ordering::Acquire)
    }

    fn reverb_ready(&self) -> bool {
        self.reverb.available() && !self.reverb_failed.load(Ordering::Acquire)
    }

    fn piper_available(&self) -> bool {
        self.piper.ready() && !self.piper_failed.load(Ordering::Acquire)
    }

    fn current_voice(&self) -> &'static str {
        *self.configured_voice.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn current_configured_engine(&self) -> String {
        self.configured_engine
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn can_speak(&self) -> Result<(), String> {
        if self.zonos3_available() || self.piper_available() {
            return Ok(());
        }
        self.select().map(|_| ())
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
        let configured = self.current_configured_engine();
        let voice = self.current_voice();
        resolve_engine_status(
            &configured,
            voice,
            find_zonos3_helper().is_some(),
            self.zonos3.ready(),
            self.zonos3_failed.load(Ordering::Acquire),
            cfg!(target_os = "macos"),
            find_reverb_helper().is_some(),
            self.reverb.model.ready(),
            self.reverb_failed.load(Ordering::Acquire),
            self.piper_available(),
            self.system.available(),
        )
    }

    fn playback(&self, active: bool) {
        self.speaking.store(active, Ordering::Release);
        if active {
            self.hushed.store(false, Ordering::Release);
        }
        *self.playback_tail.lock().unwrap() = (!active).then(|| Instant::now() + Duration::from_millis(320));
    }

    fn record_spoken_text(&self, text: &str) {
        let words = crate::remote_audio::talk::plain_words(text);
        if words.is_empty() {
            return;
        }
        let mut recent = self.recent_spoken.lock().unwrap();
        if recent.len() == 6 {
            recent.pop_front();
        }
        recent.push_back(words);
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
        // Cancel only the active generation and buffered audio, not the warm helpers.
        self.helper_control.cancel();
        self.zonos3_control.cancel();
        self.hushed.store(false, Ordering::Release);
        self.external_speaking.store(false, Ordering::Release);
        self.played.lock().unwrap().cut(Instant::now());
        self.playback(false);
    }
}

pub struct Tts {
    inner: Arc<Inner>,
}

impl Tts {
    pub fn new(
        support: &Path,
        zonos3_model: Arc<Zonos3Model>,
        reverb_model: Arc<ReverbModel>,
        piper_model: Arc<PiperModel>,
    ) -> Self {
        let layout = crate::layout::load(&crate::layout::desk2_path(support));
        let voice = normalize_voice(&layout.tts_voice);
        let remote_helper_control = Arc::new(super::reverb_session::Control::default());
        let remote_helper = Mutex::new(super::reverb_session::Session::new(remote_helper_control.clone()));
        let remote_zonos3_control = Arc::new(Zonos3Control::default());
        let remote_zonos3 = Mutex::new(Zonos3Session::new(
            support.to_path_buf(),
            remote_zonos3_control.clone(),
        ));
        Self {
            inner: Arc::new(Inner {
                support: support.to_path_buf(),
                state: Mutex::new(QueueState {
                    queue: VecDeque::new(),
                    generation: 0,
                    worker_started: false,
                }),
                cv: Condvar::new(),
                active_child: Mutex::new(None),
                zonos3: zonos3_model,
                reverb: ReverbEngine::new(reverb_model),
                piper: piper_model,
                system: SystemEngine::default(),
                reverb_failed: AtomicBool::new(false),
                piper_failed: AtomicBool::new(false),
                zonos3_failed: AtomicBool::new(false),
                speaking: AtomicBool::new(false),
                hushed: Arc::new(AtomicBool::new(false)),
                external_speaking: AtomicBool::new(false),
                played: Arc::new(Mutex::new(crate::remote_audio::cut_in::Played::default())),
                recent_spoken: Mutex::new(VecDeque::with_capacity(6)),
                playback_tail: Mutex::new(None),
                configured_engine: Mutex::new(layout.tts_engine),
                configured_voice: Mutex::new(voice),
                helper_control: Arc::default(),
                remote_helper_control,
                remote_helper,
                zonos3_control: Arc::default(),
                remote_zonos3_control,
                remote_zonos3,
                active_remote_call: Mutex::new(None),
                worker_handle: Mutex::new(None),
                shutdown: AtomicBool::new(false),
            }),
        }
    }

    pub fn set_preferences(&self, engine: &str, voice: &str) {
        *self
            .inner
            .configured_engine
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = engine.trim().to_string();
        *self
            .inner
            .configured_voice
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = normalize_voice(voice);
    }

    /// Validates an engine is available, queues `text`, and returns immediately.
    pub fn speak(&self, app: &AppHandle, text: String) -> Result<(), String> {
        self.speak_with_engine(app, text, None)
    }

    /// Like `speak`, optionally preferring ultra-fast Piper PL when ZONOS3-Mini is not active.
    pub fn speak_with_preference(
        &self,
        app: &AppHandle,
        text: String,
        prefer_piper: bool,
    ) -> Result<(), String> {
        let engine_override = if prefer_piper && self.inner.status().engine != ZONOS3_MODEL_ID {
            Some(PIPER_MODEL_ID.to_string())
        } else {
            None
        };
        self.speak_with_engine(app, text, engine_override)
    }

    pub fn speak_with_engine(
        &self,
        app: &AppHandle,
        text: String,
        engine_override: Option<String>,
    ) -> Result<(), String> {
        let text = text.trim().to_string();
        if text.is_empty() {
            return Ok(());
        }
        if text.len() > 8000 { return Err("Tekst do przeczytania jest za długi (maksymalnie 8000 bajtów)".into()); }
        self.inner.can_speak()?;
        self.enqueue(app, text, engine_override)
    }

    /// Pre-warms the active local neural voice (ZONOS3-Mini or Reverb) without sound.
    pub fn warm(&self, app: &AppHandle) -> Result<(), String> {
        let active = self.inner.status().engine;
        if active != ZONOS3_MODEL_ID && active != MODEL_ID {
            return Ok(());
        }
        self.enqueue(app, String::new(), None)
    }

    /// An empty text only gets the engine ready.
    fn enqueue(&self, app: &AppHandle, text: String, engine_override: Option<String>) -> Result<(), String> {
        let silent = text.is_empty();
        let mut st = self.inner.state.lock().unwrap();
        if st.queue.len() >= 32 { return Err("Kolejka głosu jest pełna".into()); }
        if !st.worker_started {
            let inner = Arc::clone(&self.inner);
            let handle = app.clone();
            let join = thread::Builder::new()
                .name("voice-tts".into())
                .spawn(move || worker_loop(handle, inner))
                .map_err(|e| e.to_string())?;
            *self.inner.worker_handle.lock().unwrap() = Some(join);
            st.worker_started = true;
        }
        st.queue.push_back((text, engine_override));
        // Mark speaking immediately on enqueue so the microphone capture thread never
        // races ahead of worker_loop and records the onset of Desk's own TTS.
        if !silent { self.inner.speaking.store(true, Ordering::Release); }
        self.inner.cv.notify_one();
        Ok(())
    }

    /// Stops current playback and clears every queued sentence.
    pub fn stop(&self) {
        self.inner.stop();
    }

    /// Terminates every running local TTS helper cleanly before Desk exits (no orphans).
    pub fn shutdown(&self) {
        self.inner.stop();
        self.inner.shutdown.store(true, Ordering::Release);
        self.inner.cv.notify_all();
        self.inner.remote_zonos3_control.cancel();
        self.inner.remote_helper_control.cancel();
        if let Ok(mut session) = self.inner.remote_zonos3.lock() {
            session.shutdown();
        }
        if let Some(handle) = self.inner.worker_handle.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = handle.join();
        }
    }

    pub fn status(&self) -> EngineStatus { self.inner.status() }

    pub(crate) fn clear_zonos3_failed(&self) {
        self.inner.zonos3_failed.store(false, Ordering::Release);
    }

    /// True when local Reverb-TTS is installed, ready, and has not failed.
    #[allow(dead_code)]
    pub(crate) fn reverb_available(&self) -> bool {
        self.inner.reverb_ready()
    }

    /// Pre-warms the dedicated remote-call local voice helper in a background thread.
    pub(crate) fn warm_remote_reverb(&self) {
        let active = self.inner.status().engine;
        if active == ZONOS3_MODEL_ID {
            let Some(helper) = find_zonos3_helper() else { return };
            let inner = Arc::clone(&self.inner);
            let _ = thread::Builder::new()
                .name("voice-remote-zonos3-warm".into())
                .spawn(move || {
                    let voice = inner.current_voice();
                    if let Ok(mut session) = inner.remote_zonos3.lock() {
                        let _ = session.synthesize_stream(
                            &helper,
                            inner.zonos3.dir(),
                            voice,
                            "Tak.",
                            &|| !inner.shutdown.load(Ordering::Acquire),
                            &mut |_, _| Ok(()),
                        );
                    }
                });
            return;
        }
        if !self.inner.reverb_ready() {
            return;
        }
        let inner = Arc::clone(&self.inner);
        let _ = thread::Builder::new()
            .name("voice-remote-reverb-warm".into())
            .spawn(move || {
                if let Ok(spec) = inner.reverb.build_command("Tak.")
                    && let Ok(mut session) = inner.remote_helper.lock()
                {
                    let _ = session.speak(&spec, || !inner.shutdown.load(Ordering::Acquire), |_| Ok(()));
                }
            });
    }

    /// Cancels an in-flight remote TTS synthesis ONLY when `call_id` currently owns it,
    /// so ending one phone call never interrupts another call's voice.
    pub(crate) fn cancel_remote_tts_for(&self, call_id: &str) {
        let owns = self
            .inner
            .active_remote_call
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_deref()
            == Some(call_id);
        if owns {
            self.inner.remote_zonos3_control.cancel();
            self.inner.remote_helper_control.cancel();
        }
    }

    #[cfg(test)]
    pub(crate) fn cancel_remote_reverb_for(&self, call_id: &str) {
        self.cancel_remote_tts_for(call_id);
    }

    /// Synthesizes `text` using Desk's active local voice (ZONOS3-Mini "Piotr" or the user's
    /// chosen voice by default, falling back to Reverb or Piper PL) into 16 kHz mono `f32` PCM
    /// slices streamed to `on_pcm`.
    pub(crate) fn synthesize_local_16k(
        &self,
        call_id: &str,
        text: &str,
        alive: &(dyn Fn() -> bool + Sync),
        on_pcm: &mut dyn FnMut(&[f32]) -> Result<(), String>,
    ) -> Result<(), String> {
        let text = text.trim();
        if text.is_empty() || !alive() {
            return Ok(());
        }
        struct ActiveCallGuard<'a> {
            slot: &'a Mutex<Option<String>>,
            id: &'a str,
        }
        impl Drop for ActiveCallGuard<'_> {
            fn drop(&mut self) {
                let mut g = self.slot.lock().unwrap_or_else(|e| e.into_inner());
                if g.as_deref() == Some(self.id) {
                    *g = None;
                }
            }
        }
        let status = self.inner.status();
        if status.engine == ZONOS3_MODEL_ID
            && let Some(helper) = find_zonos3_helper()
        {
            let mut session = self
                .inner
                .remote_zonos3
                .lock()
                .map_err(|_| "ZONOS3-Mini jest zajęty".to_string())?;
            if !alive() {
                return Ok(());
            }
            *self
                .inner
                .active_remote_call
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(call_id.to_string());
            let _owner_guard = ActiveCallGuard {
                slot: &self.inner.active_remote_call,
                id: call_id,
            };
            let mut voice_resampler = super::playback::CallResampler::new();
            let res = session
                .synthesize_stream(
                    &helper,
                    self.inner.zonos3.dir(),
                    status.voice,
                    text,
                    alive,
                    &mut |samples, sr| {
                        let out = voice_resampler.push_f32(samples, sr);
                        if !out.is_empty() {
                            on_pcm(&out)?;
                        }
                        Ok(())
                    },
                )
                .and_then(|()| {
                    let tail = voice_resampler.finish();
                    if !tail.is_empty() {
                        on_pcm(&tail)?;
                    }
                    Ok(())
                });
            if res.is_ok() || !alive() {
                return res;
            }
            self.inner.zonos3_failed.store(true, Ordering::Release);
            drop(session);
        }

        if self.inner.reverb_ready() {
            let spec = self.inner.reverb.build_command(text)?;
            let mut session = self
                .inner
                .remote_helper
                .lock()
                .map_err(|_| "Reverb-TTS jest zajęty".to_string())?;
            if !alive() {
                return Ok(());
            }
            *self
                .inner
                .active_remote_call
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(call_id.to_string());
            let _owner_guard = ActiveCallGuard {
                slot: &self.inner.active_remote_call,
                id: call_id,
            };
            let mut voice = super::playback::CallResampler::new();
            let res = session
                .speak(&spec, alive, |wav_path| on_pcm(&voice.push_wav(wav_path)?))
                .and_then(|()| on_pcm(&voice.finish()));
            if res.is_err() && alive() {
                self.inner.reverb_failed.store(true, Ordering::Release);
            }
            return res;
        }

        if self.inner.piper_available() {
            let (model, tokens, data_dir) = self.inner.piper.paths();
            let mut tts = VitsTts::new(VitsTtsConfig {
                model,
                tokens,
                data_dir,
                length_scale: 1.0,
                noise_scale: 0.667,
                noise_scale_w: 0.8,
                silence_scale: 0.2,
                onnx_config: OnnxConfig {
                    provider: "cpu".into(),
                    debug: false,
                    num_threads: 4,
                },
                tts_config: CommonTtsConfig {
                    max_num_sentences: 1,
                    silence_scale: 0.2,
                    ..Default::default()
                },
                ..Default::default()
            });
            let audio = tts
                .create(text, 0, 1.0)
                .map_err(|e| format!("Synteza Piper PL nie powiodła się: {e}"))?;
            if !alive() {
                return Ok(());
            }
            let mut resampler = super::playback::CallResampler::new();
            let out = resampler.push_f32(&audio.samples, audio.sample_rate);
            if !out.is_empty() {
                on_pcm(&out)?;
            }
            let tail = resampler.finish();
            if !tail.is_empty() {
                on_pcm(&tail)?;
            }
            return Ok(());
        }

        Err("Lokalny silnik mowy nie jest dostępny".into())
    }

    /// Also suppress recognition of the audio tail after playback stops.
    pub fn is_speaking(&self) -> bool {
        self.inner.speaking.load(Ordering::Acquire)
            || self.inner.playback_tail.lock().unwrap().is_some_and(|until| Instant::now() < until)
    }

    /// Reference playback loudness history fed by `playback.rs` for desktop `CutIn` echo gating.
    pub(super) fn played(&self) -> Arc<Mutex<crate::remote_audio::cut_in::Played>> {
        Arc::clone(&self.inner.played)
    }

    /// Tentatively silences speaker playback without dropping the queue, or resumes it on false alarm.
    pub(super) fn hush(&self, on: bool) {
        self.inner.hushed.store(on, Ordering::Release);
        if on {
            self.inner.played.lock().unwrap().cut(Instant::now());
        }
    }

    /// True while a fallback OS TTS process (`say`, PowerShell SAPI, `espeak-ng`) is speaking
    /// directly to the audio device without passing PCM through `playback.rs`.
    pub(super) fn is_external_speaking(&self) -> bool {
        self.inner.external_speaking.load(Ordering::Acquire)
    }

    /// True when `text` matches Desk's own recently spoken words with high acoustic likeness.
    pub(super) fn is_own_echo(&self, text: &str, alike: f32) -> bool {
        if crate::remote_audio_codex::is_interrupt_word(text) {
            return false;
        }
        let recent = self.inner.recent_spoken.lock().unwrap();
        crate::remote_audio::talk::is_own(text, alike, &recent)
    }
}

#[tauri::command]
pub fn voice_tts_retry(app: AppHandle) -> Result<EngineStatus, String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err(tr!("Desk jest zablokowany", "Desk is locked").into());
    }
    let tts = app.state::<Tts>();
    tts.inner.zonos3_failed.store(false, Ordering::Release);
    tts.inner.reverb_failed.store(false, Ordering::Release);
    tts.inner.piper_failed.store(false, Ordering::Release);
    Ok(tts.status())
}

impl Drop for Tts {
    fn drop(&mut self) {
        self.shutdown();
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
                inner.playback(false);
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

fn speak_with_piper(
    app: &AppHandle,
    inner: &Inner,
    piper_tts: &mut Option<VitsTts>,
    my_gen: u64,
    text: &str,
) -> Result<(), String> {
    if !inner.is_current(my_gen) {
        return Ok(());
    }
    if piper_tts.is_none() {
        let (model, tokens, data_dir) = inner.piper.paths();
        let tts = VitsTts::new(VitsTtsConfig {
            model,
            tokens,
            data_dir,
            length_scale: 1.0,
            noise_scale: 0.667,
            noise_scale_w: 0.8,
            silence_scale: 0.2,
            onnx_config: OnnxConfig {
                provider: "cpu".into(),
                debug: false,
                num_threads: 4,
            },
            tts_config: CommonTtsConfig {
                max_num_sentences: 1,
                silence_scale: 0.2,
                ..Default::default()
            },
            ..Default::default()
        });
        *piper_tts = Some(tts);
    }
    let tts = piper_tts.as_mut().unwrap();
    let audio = tts
        .create(text, 0, 1.0)
        .map_err(|e| format!("Synteza Piper PL nie powiodła się: {e}"))?;
    if !inner.is_current(my_gen) {
        return Ok(());
    }
    super::playback::play_samples_with_ref(
        app,
        &audio.samples,
        audio.sample_rate,
        Arc::clone(&inner.hushed),
        Some(Arc::clone(&inner.played)),
        || inner.is_current(my_gen),
    )
}

fn speak_with_zonos3(
    app: &AppHandle,
    inner: &Inner,
    session: &mut Zonos3Session,
    my_gen: u64,
    text: &str,
    voice: &str,
) -> Result<(), String> {
    if !inner.is_current(my_gen) {
        return Ok(());
    }
    let helper = find_zonos3_helper().ok_or_else(|| {
        tr!(
            "Brak programu pomocniczego zonos3-tts-helper w tej paczce Deska.",
            "Missing zonos3-tts-helper sidecar in this Desk build."
        )
        .to_string()
    })?;
    let stopped = Arc::new(AtomicBool::new(false));
    inner.zonos3_control.set_playback_stop(Some(stopped.clone()));
    struct StopGuard<'a>(&'a Zonos3Control);
    impl Drop for StopGuard<'_> {
        fn drop(&mut self) {
            self.0.set_playback_stop(None);
        }
    }
    let _stop_guard = StopGuard(&inner.zonos3_control);
    // Same path as Piper and Reverb, so `hush` works and the microphone can
    // tell Desk's own voice from the user's.
    let player = super::playback::Playback::start_with_ref(
        app,
        super::playback::OutputSource::Tts,
        stopped,
        Arc::clone(&inner.hushed),
        Some(Arc::clone(&inner.played)),
    )?;
    let res = session.synthesize_stream(
        &helper,
        inner.zonos3.dir(),
        voice,
        text,
        &|| inner.is_current(my_gen),
        &mut |samples, sr| {
            player.push_whole_f32(samples, sr);
            Ok(())
        },
    );
    if !inner.is_current(my_gen) {
        player.clear();
        return Ok(());
    }
    res?;
    player.wait_until_played(|| inner.is_current(my_gen))
}

fn worker_loop(app: AppHandle, inner: Arc<Inner>) {
    let mut zonos3_session = Zonos3Session::new(inner.support.clone(), inner.zonos3_control.clone());
    let mut helper = super::reverb_session::Session::new(inner.helper_control.clone());
    let mut piper_tts: Option<VitsTts> = None;
    loop {
        let next = {
            let mut st = inner.state.lock().unwrap();
            if inner.shutdown.load(Ordering::Acquire) { return; }
            if let Some((text, engine_override)) = st.queue.pop_front() {
                Some((text, engine_override, st.generation))
            } else {
                let _ = inner.cv.wait_timeout(st, Duration::from_secs(1)).unwrap();
                None
            }
        };
        let Some((text, engine_override, my_gen)) = next else {
            if inner.shutdown.load(Ordering::Acquire) { return; }
            zonos3_session.idle();
            if let Ok(mut remote) = inner.remote_zonos3.try_lock() {
                remote.idle();
            }
            helper.idle();
            continue;
        };
        let engine = inner.status();
        let _ = app.emit_to("main", "voice://engine", engine.clone());
        if text.is_empty() {
            // One word that nobody hears. A failure shows when there is something to say.
            if engine.engine == ZONOS3_MODEL_ID
                && let Some(bin) = find_zonos3_helper()
            {
                let _ = zonos3_session.synthesize_stream(
                    &bin,
                    inner.zonos3.dir(),
                    engine.voice,
                    "Tak.",
                    &|| inner.is_current(my_gen),
                    &mut |_, _| Ok(()),
                );
            } else if engine.engine == MODEL_ID
                && let Ok(spec) = inner.reverb.build_command("Tak.")
            {
                let _ = helper.speak(&spec, || inner.is_current(my_gen), |_| Ok(()));
            }
            continue;
        }

        let requested = engine_override.as_deref().map(str::trim);
        let want_reverb = requested == Some("reverb") && inner.reverb_ready();
        let want_piper = matches!(requested, Some("piper" | "piper-pl")) && inner.piper_available();
        let use_zonos3 = !want_reverb
            && !want_piper
            && (engine.engine == ZONOS3_MODEL_ID
                || (requested == Some(ZONOS3_MODEL_ID) && inner.zonos3_available()));

        if use_zonos3 {
            if !inner.is_current(my_gen) {
                continue;
            }
            inner.record_spoken_text(&text);
            inner.playback(true);
            emit_speaking(&app, "start", &text);
            let outcome = speak_with_zonos3(
                &app,
                &inner,
                &mut zonos3_session,
                my_gen,
                &text,
                engine.voice,
            );
            if outcome.is_ok() || !inner.is_current(my_gen) {
                if inner.is_current(my_gen) {
                    inner.playback(false);
                    emit_speaking(&app, "end", &text);
                }
                continue;
            }
            // ZONOS3 failed mid-flight: mark start_failed, inform UI, and fall through to previous voice.
            inner.zonos3_failed.store(true, Ordering::Release);
            let _ = app.emit_to("main", "voice://engine", inner.status());
            if inner.is_current(my_gen) {
                inner.playback(false);
                emit_speaking(&app, "end", &text);
            }
        }

        let effective = inner.status();
        let use_piper = want_piper || (!want_reverb && effective.engine == PIPER_MODEL_ID);
        if use_piper {
            if !inner.is_current(my_gen) {
                continue;
            }
            inner.record_spoken_text(&text);
            inner.playback(true);
            emit_speaking(&app, "start", &text);
            let outcome = speak_with_piper(&app, &inner, &mut piper_tts, my_gen, &text);
            if inner.is_current(my_gen) {
                inner.playback(false);
                emit_speaking(&app, "end", &text);
            }
            if let Err(e) = outcome
                && inner.is_current(my_gen)
            {
                piper_tts = None;
                inner.piper_failed.store(true, Ordering::Release);
                let _ = app.emit_to("main", "voice://engine", inner.status());
                super::error(&app, e);
            }
            continue;
        }
        let use_reverb = want_reverb || effective.engine == MODEL_ID;
        process_utterance(
            &inner,
            my_gen,
            &text,
            || inner.select().and_then(|e| e.build_command(&text)),
            |inner, generation, spec| {
                if use_reverb {
                    helper.speak(&spec, || inner.is_current(generation), |file| {
                        super::playback::play_wav_with_ref(
                            &app,
                            file,
                            Arc::clone(&inner.hushed),
                            Some(Arc::clone(&inner.played)),
                            || inner.is_current(generation),
                        )
                    })
                } else { run_speak_command(inner, generation, spec) }
            },
            |state, t| {
                if state == "start" {
                    inner.record_spoken_text(t);
                }
                inner.playback(state == "start");
                emit_speaking(&app, state, t);
            },
            |e| {
                if use_reverb {
                    inner.reverb_failed.store(true, Ordering::Release);
                    let _ = app.emit_to("main", "voice://engine", inner.status());
                }
                super::error(&app, e);
            },
        );
    }
}

fn run_speak_command(inner: &Inner, my_gen: u64, spec: SpeakCommand) -> Result<(), String> {
    struct ExternalGuard<'a>(&'a AtomicBool);
    impl Drop for ExternalGuard<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }
    inner.external_speaking.store(true, Ordering::Release);
    let _guard = ExternalGuard(&inner.external_speaking);
    let started = Instant::now();
    let mut cmd = crate::background::command(&spec.program);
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
        let _ = crate::background::command("taskkill.exe")
            .args(["/T", "/F", "/PID", &child.id().to_string()])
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
            bot_openai_consent_needed: None,
            bot_words_need_openai: None,
        });
    }
    if let Some(tts) = app.try_state::<Tts>() {
        tts.warm_remote_reverb();
    }
    let _ = app.emit_to("main", CALL_INCOMING_EVENT, call);
}

/// Queues `text` to be spoken by the active local voice (ZONOS3-Mini "Piotr" by default,
/// or the user's selected engine/fallback) and returns immediately.
#[tauri::command]
pub fn voice_speak(app: AppHandle, text: String, engine: Option<String>) -> Result<(), String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err(tr!("Desk jest zablokowany", "Desk is locked").into());
    }
    if text.trim().is_empty()
        && matches!(engine.as_deref(), None | Some("auto" | "zonos3" | "reverb"))
    {
        return app.state::<Tts>().warm(&app);
    }
    app.state::<Tts>().speak_with_engine(&app, text, engine)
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
            engine: "system", reason: Some("helper_missing"), reverb: false, zonos3: false, voice: DEFAULT_ZONOS3_VOICE,
        });
    }

    #[test]
    fn fallback_status_distinguishes_missing_weights_failed_start_and_platform() {
        assert_eq!(engine_status(true, true, false, false, true).reason, Some("weights_missing"));
        assert_eq!(engine_status(true, true, true, true, true).reason, Some("start_failed"));
        assert_eq!(engine_status(false, true, true, false, true).reason, Some("unsupported_platform"));
        assert_eq!(engine_status(true, false, false, false, false).engine, "unavailable");
        assert_eq!(engine_status(true, true, true, false, true), EngineStatus {
            engine: "reverb", reason: None, reverb: true, zonos3: false, voice: DEFAULT_ZONOS3_VOICE,
        });
        // Piper, once downloaded, does not make Reverb look available (L-12).
        assert_eq!(with_piper(engine_status(false, false, false, false, true), true), EngineStatus {
            engine: PIPER_MODEL_ID, reason: None, reverb: false, zonos3: false, voice: DEFAULT_ZONOS3_VOICE,
        });
        assert!(with_piper(engine_status(true, true, false, false, true), true).reverb);
    }

    #[test]
    fn default_local_voice_is_zonos3_piotr_and_falls_back_with_clear_reason_until_ready() {
        // Ready on Linux/Windows/macOS without Reverb -> ZONOS3-Mini ("piotr") active.
        let ready = resolve_engine_status("", "piotr", true, true, false, false, false, false, false, true, true);
        assert_eq!(ready, EngineStatus {
            engine: ZONOS3_MODEL_ID,
            reason: None,
            reverb: false,
            zonos3: true,
            voice: "piotr",
        });

        // Missing ZONOS3 weights on Mac with Reverb installed -> speaks Reverb, reports weights_missing.
        let fallback_mac = resolve_engine_status("", "piotr", true, false, false, true, true, true, false, true, true);
        assert_eq!(fallback_mac.engine, MODEL_ID);
        assert_eq!(fallback_mac.reason, Some("weights_missing"));

        // Helper failed on Windows with Piper installed -> speaks Piper, reports start_failed.
        let fallback_win = resolve_engine_status("", "marek", true, true, true, false, false, false, false, true, true);
        assert_eq!(fallback_win.engine, PIPER_MODEL_ID);
        assert_eq!(fallback_win.reason, Some("start_failed"));
        assert_eq!(fallback_win.voice, "marek");

        // User explicitly picked Reverb -> stays on Reverb even when ZONOS3 is ready.
        let explicit_reverb = resolve_engine_status("reverb", "piotr", true, true, false, true, true, true, false, true, true);
        assert_eq!(explicit_reverb.engine, MODEL_ID);
        assert_eq!(explicit_reverb.reason, None);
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

        let linux_spd = build_system_command_with(Os::Linux, hostile, None, |p| {
            p == Path::new("/usr/bin/spd-say")
        })
        .unwrap();
        assert_eq!(linux_spd.program, "/usr/bin/spd-say");
        assert_eq!(linux_spd.args, vec!["-l", "pl", "-w", "-e"]);
        assert_eq!(linux_spd.stdin.as_deref(), Some(hostile));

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
        let remote_helper_control = Arc::new(super::super::reverb_session::Control::default());
        let remote_helper = Mutex::new(super::super::reverb_session::Session::new(remote_helper_control.clone()));
        let remote_zonos3_control = Arc::new(Zonos3Control::default());
        let remote_zonos3 = Mutex::new(Zonos3Session::new(
            tmp.to_path_buf(),
            remote_zonos3_control.clone(),
        ));
        Inner {
            support: tmp.to_path_buf(),
            state: Mutex::new(QueueState {
                queue: VecDeque::new(),
                generation: 0,
                worker_started: false,
            }),
            cv: Condvar::new(),
            active_child: Mutex::new(None),
            zonos3: Arc::new(Zonos3Model::new(tmp)),
            reverb: ReverbEngine::new(Arc::new(ReverbModel::new(tmp))),
            piper: Arc::new(PiperModel::new(tmp)),
            system: SystemEngine::default(),
            reverb_failed: AtomicBool::new(false),
            piper_failed: AtomicBool::new(false),
            zonos3_failed: AtomicBool::new(false),
            speaking: AtomicBool::new(false),
            hushed: Arc::new(AtomicBool::new(false)),
            external_speaking: AtomicBool::new(false),
            played: Arc::new(Mutex::new(crate::remote_audio::cut_in::Played::default())),
            recent_spoken: Mutex::new(VecDeque::with_capacity(6)),
            playback_tail: Mutex::new(None),
            configured_engine: Mutex::new(String::new()),
            configured_voice: Mutex::new(DEFAULT_ZONOS3_VOICE),
            helper_control: Arc::default(),
            remote_helper_control,
            remote_helper,
            zonos3_control: Arc::default(),
            remote_zonos3_control,
            remote_zonos3,
            active_remote_call: Mutex::new(None),
            worker_handle: Mutex::new(None),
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

    #[test]
    fn cancel_remote_reverb_for_only_cancels_owning_call() {
        let tmp = tempfile::tempdir().unwrap();
        let tts = Tts { inner: Arc::new(test_inner(tmp.path())) };

        // While call-B owns remote Reverb, ending call-A must NOT send cancel.
        *tts.inner.active_remote_call.lock().unwrap() = Some("call-B".into());
        tts.cancel_remote_reverb_for("call-A");
        assert_eq!(tts.inner.remote_helper_control.cancel_count(), 0);

        // Ending call-B itself DOES cancel it.
        tts.cancel_remote_reverb_for("call-B");
        assert_eq!(tts.inner.remote_helper_control.cancel_count(), 1);
    }

    #[test]
    fn piper_extract_tar_bz2_strips_top_dir_without_system_bzip2() {
        let tmp = tempfile::tempdir().unwrap();
        let archive_path = tmp.path().join("piper.tar.bz2");
        {
            let file = File::create(&archive_path).unwrap();
            let encoder = bzip2::write::BzEncoder::new(file, bzip2::Compression::fast());
            let mut tar = tar::Builder::new(encoder);

            let mut add = |name: &str, data: &[u8]| {
                let mut header = tar::Header::new_gnu();
                header.set_size(data.len() as u64);
                header.set_mode(0o644);
                header.set_cksum();
                tar.append_data(&mut header, name, data).unwrap();
            };
            add("vits-piper-pl_PL-gosia-medium/tokens.txt", b"a 1\nb 2\n");
            add("vits-piper-pl_PL-gosia-medium/espeak-ng-data/phontab", b"phontab-bytes");
            tar.into_inner().unwrap().finish().unwrap();
        }

        let dest = tmp.path().join("out");
        fs::create_dir_all(&dest).unwrap();
        extract_tar_bz2_strip1(&archive_path, &dest).unwrap();
        assert_eq!(fs::read_to_string(dest.join("tokens.txt")).unwrap(), "a 1\nb 2\n");
        assert_eq!(
            fs::read(dest.join("espeak-ng-data/phontab")).unwrap(),
            b"phontab-bytes"
        );

        // Path traversal entries inside an archive are rejected.
        let bad_archive = tmp.path().join("bad.tar.bz2");
        {
            let file = File::create(&bad_archive).unwrap();
            let encoder = bzip2::write::BzEncoder::new(file, bzip2::Compression::fast());
            let mut tar = tar::Builder::new(encoder);
            let data = b"nope";
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            // Set path bytes directly to embed a parent-dir traversal entry.
            let raw_path = b"top/../escape.txt";
            header.as_old_mut().name[..raw_path.len()].copy_from_slice(raw_path);
            header.set_cksum();
            tar.append(&header, &data[..]).unwrap();
            tar.into_inner().unwrap().finish().unwrap();
        }
        let bad_dest = tmp.path().join("bad-out");
        fs::create_dir_all(&bad_dest).unwrap();
        assert!(extract_tar_bz2_strip1(&bad_archive, &bad_dest).is_err());
        assert!(!tmp.path().join("escape.txt").exists());
    }

    #[test]
    fn reverb_is_recommended_only_when_supported() {
        let tmp = tempfile::tempdir().unwrap();
        let model = ReverbModel::new(tmp.path());
        assert!(!model.info_with_support(REVERB_REV, &REVERB_FILES, false).recommended);
        assert!(model.info_with_support(REVERB_REV, &REVERB_FILES, true).recommended);
        assert!(!missing_engine_error(Os::Linux).contains("Reverb"));
        assert!(!missing_engine_error(Os::Windows).contains("Reverb"));
    }
}
