//! Live meeting & conversation transcription (plan part 3, points 14-22).
//!
//! - Triggered by voice (`"desk, transkrypcja"` / `"hej desk, transkrypcja"`,
//!   stopped by `"desk, koniec transkrypcji"` / `"hej desk, koniec transkrypcji"`),
//!   UI button, or shortcut.
//! - Captures microphone (`cpal`) and optionally system audio (ScreenCaptureKit,
//!   WASAPI loopback or a PipeWire/PulseAudio monitor).
//! - Processes speech in bounded VAD chunks (max 14 s) through the existing
//!   shared Parakeet `Stt` worker so hour-long meetings never blow up memory.
//! - Runs streaming speaker diarization (`diarize.rs`), writes Markdown with
//!   timestamps incrementally, and keeps audio recording off by default (opt-in
//!   streaming WAV when enabled).
//! - Summarizes locally/offline by default. Cloud agents require explicit user
//!   consent (`allowCloud = true`) and run with restrictive tool policies.

use super::{
    diarize::{AudioChannel, Diarizer, Embedding, extract_embedding},
    mic,
    stt::{RATE, Stt, TranscriptJob},
    system_audio::{self, SystemAudioStream, SystemAudioSupport},
    transcription_agent::{SummaryAgent, run_cli_readonly},
    transcription_flow::{AudioFrame, CaptureDrain, CaptureGate, StartConsent},
    vad::{Block, N, Vad},
};
use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};

pub const UPDATE_EVENT: &str = "transcription://update";
const MAX_ID_LEN: usize = 80;
const MAX_TITLE_LEN: usize = 160;
const MAX_SPEAKER_NAME_LEN: usize = 60;
const MAX_AGENT_PROMPT_CHARS: usize = 60_000;
const STT_FLUSH_TIMEOUT: Duration = Duration::from_secs(30);
const DAY_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AudioSource {
    #[default]
    Mic,
    MicAndSystem,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TranscriptionPhase {
    #[default]
    Idle,
    Recording,
    Paused,
    Summarizing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TranscriptionTaskStatus {
    Open,
    Session,
    Workflow,
    Task,
    Notes,
    Skipped,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TranscriptionSettings {
    pub privacy_accepted: bool,
    pub retention_days: Option<u32>,
    pub save_audio: bool,
    pub diarize: bool,
    pub default_source: AudioSource,
    pub default_project_path: Option<String>,
}

impl Default for TranscriptionSettings {
    fn default() -> Self {
        Self {
            privacy_accepted: false,
            retention_days: None,
            save_audio: false,
            diarize: true,
            default_source: AudioSource::Mic,
            default_project_path: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionSegment {
    pub id: u64,
    pub start_ms: u64,
    pub end_ms: u64,
    pub speaker_id: String,
    pub channel: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionTask {
    pub id: String,
    pub owner: String,
    pub title: String,
    pub due: String,
    pub status: TranscriptionTaskStatus,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionSummary {
    pub overview: String,
    pub decisions: Vec<String>,
    pub tasks: Vec<TranscriptionTask>,
    pub open_questions: Vec<String>,
    pub model_used: String,
    pub generated_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionRecord {
    pub id: String,
    pub title: String,
    pub created_ms: u64,
    pub duration_ms: u64,
    pub source: AudioSource,
    pub project_path: Option<String>,
    pub markdown_path: String,
    pub audio_path: Option<String>,
    pub speakers: BTreeMap<String, String>,
    pub segments: Vec<TranscriptionSegment>,
    pub summary: Option<TranscriptionSummary>,
    pub saved: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionListItem {
    pub id: String,
    pub title: String,
    pub created_ms: u64,
    pub duration_ms: u64,
    pub source: AudioSource,
    pub project_path: Option<String>,
    pub segment_count: usize,
    pub speaker_count: usize,
    pub has_summary: bool,
    pub task_count: usize,
    pub snippet: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionLiveStatus {
    pub phase: TranscriptionPhase,
    pub session_id: Option<String>,
    pub title: String,
    pub source: AudioSource,
    pub diarize: bool,
    pub save_audio: bool,
    pub project_path: Option<String>,
    pub started_ms: u64,
    pub elapsed_ms: u64,
    pub paused: bool,
    pub partial_text: String,
    pub partial_channel: String,
    pub segments: Vec<TranscriptionSegment>,
    pub speakers: BTreeMap<String, String>,
    pub chunk_count: u64,
    pub dropped_chunks: u64,
    pub audio_warning: Option<String>,
    pub last_record_id: Option<String>,
    pub system_audio: SystemAudioSupport,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionAnswer {
    pub answer: String,
    pub model_used: String,
    pub citations: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VoiceCommand {
    Start,
    Stop,
    Pause,
    Resume,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn unlocked(app: &AppHandle) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()
}

/// Fold Polish diacritics and lowercase for reliable command and search matching.
pub fn normalize_text(raw: &str) -> String {
    raw.to_lowercase()
        .chars()
        .map(|c| match c {
            'ą' => 'a',
            'ć' => 'c',
            'ę' => 'e',
            'ł' => 'l',
            'ń' => 'n',
            'ó' => 'o',
            'ś' => 's',
            'ź' | 'ż' => 'z',
            other if other.is_alphanumeric() || other.is_whitespace() => other,
            _ => ' ',
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Recognize transcription commands from text already stripped of `"desk,"` / `"hej desk,"`.
pub fn parse_voice_command(command: &str) -> Option<VoiceCommand> {
    let norm = normalize_text(command);
    match norm.as_str() {
        "transkrypcja"
        | "zacznij transkrypcje"
        | "rozpocznij transkrypcje"
        | "start transkrypcji"
        | "wlacz transkrypcje"
        | "spisuj rozmowe"
        | "transcribe"
        | "start transcription" => Some(VoiceCommand::Start),
        "koniec transkrypcji"
        | "zakoncz transkrypcje"
        | "zatrzymaj transkrypcje"
        | "stop transkrypcji"
        | "wylacz transkrypcje"
        | "stop transcription" => Some(VoiceCommand::Stop),
        "pauza transkrypcji" | "wstrzymaj transkrypcje" | "pause transcription" => {
            Some(VoiceCommand::Pause)
        }
        "wznow transkrypcje" | "resume transcription" => Some(VoiceCommand::Resume),
        _ => None,
    }
}

/// Parse a full utterance including optional `"hej desk,"` / `"desk,"` prefix.
#[cfg(test)]
pub fn parse_raw_utterance(raw: &str) -> Option<VoiceCommand> {
    let stripped = super::stt::agent_text(raw)?;
    parse_voice_command(stripped)
}

pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn format_timestamp(ms: u64) -> String {
    let total_secs = ms / 1000;
    let h = total_secs / 3600;
    let m = (total_secs % 3600) / 60;
    let s = total_secs % 60;
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

fn format_date_iso(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    DateTime::from_timestamp(secs, 0)
        .map(|dt| {
            dt.with_timezone(&Local)
                .format("%Y-%m-%d %H:%M:%S")
                .to_string()
        })
        .unwrap_or_else(|| "1970-01-01 00:00:00".into())
}

fn default_title(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    DateTime::from_timestamp(secs, 0)
        .map(|dt| {
            format!(
                "Transkrypcja {}",
                dt.with_timezone(&Local).format("%Y-%m-%d %H:%M")
            )
        })
        .unwrap_or_else(|| "Transkrypcja".into())
}

fn make_id(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let stamp = DateTime::from_timestamp(secs, 0)
        .map(|dt| dt.with_timezone(&Local).format("%Y%m%d-%H%M%S").to_string())
        .unwrap_or_else(|| ms.to_string());
    let nonce: u64 = rand::random();
    format!("tr-{stamp}-{nonce:016x}")
}

fn store_dir(support: &Path) -> PathBuf {
    support.join("transcriptions")
}

fn settings_path(support: &Path) -> PathBuf {
    store_dir(support).join("settings.json")
}

fn record_md_path(support: &Path, id: &str) -> PathBuf {
    store_dir(support).join(format!("{id}.md"))
}

fn record_json_path(support: &Path, id: &str) -> PathBuf {
    store_dir(support).join(format!("{id}.json"))
}

fn record_wav_path(support: &Path, id: &str) -> PathBuf {
    store_dir(support).join(format!("{id}.wav"))
}

fn write_private_atomic(path: &Path, contents: &[u8]) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or_else(|| "Brak katalogu nadrzędnego".to_string())?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("transcription");
    let nonce: u64 = rand::random();
    let tmp = dir.join(format!(".{name}.{nonce:016x}.tmp"));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let res = (|| -> Result<(), String> {
        let mut f = opts.open(&tmp).map_err(|e| e.to_string())?;
        f.write_all(contents).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
        drop(f);
        fs::rename(&tmp, path).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

pub fn load_settings(support: &Path) -> TranscriptionSettings {
    fs::read_to_string(settings_path(support))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_settings(support: &Path, settings: &TranscriptionSettings) -> Result<(), String> {
    let mut clean = settings.clone();
    if let Some(days) = clean.retention_days {
        clean.retention_days = (days > 0).then_some(days.clamp(1, 3650));
    }
    if let Some(p) = &clean.default_project_path
        && p.trim().is_empty()
    {
        clean.default_project_path = None;
    }
    let json = serde_json::to_vec_pretty(&clean).map_err(|e| e.to_string())?;
    write_private_atomic(&settings_path(support), &json)
}

fn yaml_quote(s: &str) -> String {
    let clean = s.replace(['\r', '\n'], " ");
    format!("\"{}\"", clean.replace('\\', "\\\\").replace('"', "\\\""))
}

pub fn render_markdown(rec: &TranscriptionRecord) -> String {
    let source_label = match rec.source {
        AudioSource::Mic => "mic",
        AudioSource::MicAndSystem => "micAndSystem",
    };
    let mut out = String::new();
    out.push_str("---\n");
    out.push_str(&format!("id: {}\n", rec.id));
    out.push_str(&format!("title: {}\n", yaml_quote(&rec.title)));
    out.push_str(&format!(
        "date: {}\n",
        yaml_quote(&format_date_iso(rec.created_ms))
    ));
    out.push_str(&format!(
        "duration: {}\n",
        yaml_quote(&format_timestamp(rec.duration_ms))
    ));
    out.push_str(&format!("source: {source_label}\n"));
    if let Some(p) = &rec.project_path {
        out.push_str(&format!("project: {}\n", yaml_quote(p)));
    }
    if !rec.speakers.is_empty() {
        out.push_str("speakers:\n");
        for (id, name) in &rec.speakers {
            out.push_str(&format!("  {id}: {}\n", yaml_quote(name)));
        }
    }
    out.push_str("---\n\n");
    out.push_str(&format!("# {}\n\n", rec.title));
    out.push_str(&format!(
        "- **Data:** {}\n- **Czas trwania:** {}\n- **Źródło:** {}\n\n",
        format_date_iso(rec.created_ms),
        format_timestamp(rec.duration_ms),
        match rec.source {
            AudioSource::Mic => "Mikrofon",
            AudioSource::MicAndSystem => "Mikrofon + dźwięk systemu",
        }
    ));

    if let Some(sum) = &rec.summary {
        out.push_str("## Podsumowanie\n\n");
        out.push_str(&format!("*Model: {}*\n\n", sum.model_used));
        if !sum.overview.trim().is_empty() {
            out.push_str("### O czym była rozmowa\n\n");
            out.push_str(sum.overview.trim());
            out.push_str("\n\n");
        }
        if !sum.decisions.is_empty() {
            out.push_str("### Decyzje\n\n");
            for d in &sum.decisions {
                out.push_str(&format!("- {d}\n"));
            }
            out.push('\n');
        }
        if !sum.tasks.is_empty() {
            out.push_str("### Zadania\n\n");
            for t in &sum.tasks {
                let mark = if t.status == TranscriptionTaskStatus::Skipped {
                    "~"
                } else {
                    ""
                };
                let mut meta = Vec::new();
                if !t.owner.trim().is_empty() {
                    meta.push(format!("kto: {}", t.owner.trim()));
                }
                if !t.due.trim().is_empty() {
                    meta.push(format!("do: {}", t.due.trim()));
                }
                let meta_s = if meta.is_empty() {
                    String::new()
                } else {
                    format!(" ({})", meta.join(", "))
                };
                out.push_str(&format!("- [ ] {mark}{}{mark}{meta_s}\n", t.title.trim()));
            }
            out.push('\n');
        }
        if !sum.open_questions.is_empty() {
            out.push_str("### Otwarte pytania\n\n");
            for q in &sum.open_questions {
                out.push_str(&format!("- {q}\n"));
            }
            out.push('\n');
        }
    }

    out.push_str("## Transkrypcja\n\n");
    for seg in &rec.segments {
        let speaker = rec
            .speakers
            .get(&seg.speaker_id)
            .map(String::as_str)
            .unwrap_or(&seg.speaker_id);
        out.push_str(&format!(
            "- `[{}]` **{}:** {}\n",
            format_timestamp(seg.start_ms),
            speaker,
            seg.text.trim()
        ));
    }
    out
}

pub fn save_record(support: &Path, rec: &TranscriptionRecord) -> Result<(), String> {
    if !is_valid_id(&rec.id) {
        return Err("Nieprawidłowy identyfikator transkrypcji".into());
    }
    let md = render_markdown(rec);
    write_private_atomic(&record_md_path(support, &rec.id), md.as_bytes())?;
    let json = serde_json::to_vec_pretty(rec).map_err(|e| e.to_string())?;
    write_private_atomic(&record_json_path(support, &rec.id), &json)?;
    if let Some(proj) = &rec.project_path
        && rec.saved
    {
        let p = Path::new(proj);
        if p.is_dir() {
            let dir = project_export_dir(p)?.join("transcriptions");
            if let Ok(meta) = fs::symlink_metadata(&dir)
                && (!meta.is_dir() || meta.file_type().is_symlink())
            {
                return Err("Folder eksportu nie może być dowiązaniem ani plikiem.".into());
            }
            let copy_path = dir.join(format!("{}.md", rec.id));
            write_private_atomic(&copy_path, md.as_bytes())?;
        }
    }
    Ok(())
}

pub fn load_record(support: &Path, id: &str) -> Result<TranscriptionRecord, String> {
    if !is_valid_id(id) {
        return Err("Nieprawidłowy identyfikator transkrypcji".into());
    }
    let path = record_json_path(support, id);
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options
        .open(&path)
        .map_err(|_| format!("Nie znaleziono transkrypcji: {id}"))?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    const MAX_RECORD_BYTES: u64 = 16 * 1024 * 1024;
    if !metadata.is_file() || metadata.len() > MAX_RECORD_BYTES {
        return Err("Plik transkrypcji ma nieprawidłowy typ lub jest zbyt duży.".into());
    }
    let mut raw = String::new();
    file.take(MAX_RECORD_BYTES + 1)
        .read_to_string(&mut raw)
        .map_err(|e| e.to_string())?;
    if raw.len() as u64 > MAX_RECORD_BYTES {
        return Err("Plik transkrypcji jest zbyt duży.".into());
    }
    let record: TranscriptionRecord =
        serde_json::from_str(&raw).map_err(|_| "Uszkodzony plik transkrypcji.".to_string())?;
    if record.id != id {
        return Err("Niezgodny identyfikator transkrypcji.".into());
    }
    Ok(record)
}

fn record_matches_query(rec: &TranscriptionRecord, query_norm: &str) -> (bool, String) {
    if query_norm.is_empty() {
        let snippet = rec
            .summary
            .as_ref()
            .map(|s| s.overview.clone())
            .filter(|s| !s.is_empty())
            .or_else(|| rec.segments.first().map(|s| s.text.clone()))
            .unwrap_or_default();
        return (true, clip_chars(&snippet, 160));
    }
    if normalize_text(&rec.title).contains(query_norm) {
        return (true, clip_chars(&rec.title, 160));
    }
    for name in rec.speakers.values() {
        if normalize_text(name).contains(query_norm) {
            let snippet = rec.segments.first().map(|s| s.text.as_str()).unwrap_or("");
            return (true, clip_chars(snippet, 160));
        }
    }
    if let Some(sum) = &rec.summary {
        if normalize_text(&sum.overview).contains(query_norm) {
            return (true, clip_chars(&sum.overview, 160));
        }
        for line in sum
            .decisions
            .iter()
            .chain(sum.open_questions.iter())
            .chain(sum.tasks.iter().map(|t| &t.title))
        {
            if normalize_text(line).contains(query_norm) {
                return (true, clip_chars(line, 160));
            }
        }
    }
    for seg in &rec.segments {
        if normalize_text(&seg.text).contains(query_norm) {
            return (
                true,
                format!(
                    "[{}] {}",
                    format_timestamp(seg.start_ms),
                    clip_chars(&seg.text, 140)
                ),
            );
        }
    }
    (false, String::new())
}

fn clip_chars(s: &str, max: usize) -> String {
    let mut out: String = s.chars().take(max).collect();
    if s.chars().count() > max {
        out.push('…');
    }
    out
}

pub fn list_records(support: &Path, query: Option<&str>) -> Vec<TranscriptionListItem> {
    let dir = store_dir(support);
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let q = normalize_text(query.unwrap_or(""));
    let mut items = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !is_valid_id(stem) {
            continue;
        }
        let Ok(rec) = load_record(support, stem) else {
            continue;
        };
        let (matched, snippet) = record_matches_query(&rec, &q);
        if !matched {
            continue;
        }
        items.push(TranscriptionListItem {
            id: rec.id,
            title: rec.title,
            created_ms: rec.created_ms,
            duration_ms: rec.duration_ms,
            source: rec.source,
            project_path: rec.project_path,
            segment_count: rec.segments.len(),
            speaker_count: rec.speakers.len(),
            has_summary: rec.summary.is_some(),
            task_count: rec.summary.as_ref().map(|s| s.tasks.len()).unwrap_or(0),
            snippet,
        });
    }
    items.sort_by(|a, b| b.created_ms.cmp(&a.created_ms));
    items
}

pub fn delete_record(support: &Path, id: &str) -> Result<(), String> {
    if !is_valid_id(id) {
        return Err("Nieprawidłowy identyfikator transkrypcji".into());
    }
    // Explicit project exports are user documents, not retention-managed cache.
    // Delete only the archive's own three files and surface filesystem errors.
    for p in [
        record_md_path(support, id),
        record_json_path(support, id),
        record_wav_path(support, id),
    ] {
        match fs::remove_file(p) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("Nie udało się usunąć transkrypcji: {e}")),
        }
    }
    Ok(())
}

/// Delete transcripts older than `retention_days` (returns count removed).
pub fn prune_expired(support: &Path, retention_days: Option<u32>, now: u64) -> usize {
    let Some(days) = retention_days.filter(|&d| d > 0) else {
        return 0;
    };
    let max_age_ms = (days as u64).saturating_mul(DAY_MS);
    let mut removed = 0usize;
    for item in list_records(support, None) {
        if now.saturating_sub(item.created_ms) >= max_age_ms
            && delete_record(support, &item.id).is_ok()
        {
            removed += 1;
        }
    }
    removed
}

fn project_export_dir(root: &Path) -> Result<PathBuf, String> {
    if !root.is_dir() {
        return Err("Wybrany folder projektu nie istnieje.".into());
    }
    let dir = root.join(".desk");
    match fs::symlink_metadata(&dir) {
        Ok(meta) if !meta.is_dir() || meta.file_type().is_symlink() => {
            return Err("Folder .desk projektu nie może być dowiązaniem ani plikiem.".into());
        }
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(&dir).map_err(|e| e.to_string())?
        }
        Err(e) => return Err(e.to_string()),
    }
    Ok(dir)
}

pub fn append_project_note(
    project_path: &str,
    record_title: &str,
    task: &TranscriptionTask,
) -> Result<String, String> {
    let root = Path::new(project_path.trim());
    if !root.is_dir() {
        return Err("Wybrany folder projektu nie istnieje.".into());
    }
    let notes_dir = project_export_dir(root)?;
    let notes_path = notes_dir.join("notes.md");
    let mut meta = Vec::new();
    if !task.owner.trim().is_empty() {
        meta.push(format!("kto: {}", task.owner.trim()));
    }
    if !task.due.trim().is_empty() {
        meta.push(format!("do: {}", task.due.trim()));
    }
    let meta_s = if meta.is_empty() {
        String::new()
    } else {
        format!(" ({})", meta.join(", "))
    };
    let line = format!(
        "- [ ] {}{meta_s} - *{} ({})*\n",
        task.title.trim(),
        record_title.trim(),
        format_date_iso(now_ms())
    );
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options.open(&notes_path).map_err(|e| e.to_string())?;
    if file.metadata().map(|m| m.len()).unwrap_or(0) == 0 {
        file.write_all(b"# Notatki projektu\n\n")
            .map_err(|e| e.to_string())?;
    }
    file.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
    Ok(notes_path.display().to_string())
}

// ── Streaming WAV writer (O(1) memory, opt-in only) ─────────────────────────

pub(super) struct WavWriter {
    file: File,
    data_bytes: u32,
}

impl WavWriter {
    pub fn create(path: &Path, sample_rate: u32) -> Result<Self, String> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts.open(path).map_err(|e| e.to_string())?;
        file.write_all(&wav_header(sample_rate, 0))
            .map_err(|e| e.to_string())?;
        Ok(Self {
            file,
            data_bytes: 0,
        })
    }

    pub fn push_f32(&mut self, samples: &[f32]) -> Result<(), String> {
        if self.data_bytes >= u32::MAX - 1024 {
            return Ok(());
        }
        let mut bytes = Vec::with_capacity(samples.len() * 2);
        for &s in samples {
            let clamped = if s.is_finite() {
                s.clamp(-1.0, 1.0)
            } else {
                0.0
            };
            let pcm = (clamped * i16::MAX as f32).round() as i16;
            bytes.extend_from_slice(&pcm.to_le_bytes());
        }
        self.file.write_all(&bytes).map_err(|e| e.to_string())?;
        self.data_bytes = self.data_bytes.saturating_add(bytes.len() as u32);
        Ok(())
    }

    pub fn finish(mut self, sample_rate: u32) -> Result<(), String> {
        self.file
            .seek(SeekFrom::Start(0))
            .map_err(|e| e.to_string())?;
        self.file
            .write_all(&wav_header(sample_rate, self.data_bytes))
            .map_err(|e| e.to_string())?;
        self.file.sync_all().map_err(|e| e.to_string())?;
        Ok(())
    }
}

fn wav_header(sample_rate: u32, data_bytes: u32) -> [u8; 44] {
    let mut h = [0u8; 44];
    let byte_rate = sample_rate.saturating_mul(2);
    h[0..4].copy_from_slice(b"RIFF");
    h[4..8].copy_from_slice(&36u32.saturating_add(data_bytes).to_le_bytes());
    h[8..12].copy_from_slice(b"WAVE");
    h[12..16].copy_from_slice(b"fmt ");
    h[16..20].copy_from_slice(&16u32.to_le_bytes()); // PCM
    h[20..22].copy_from_slice(&1u16.to_le_bytes()); // linear PCM
    h[22..24].copy_from_slice(&1u16.to_le_bytes()); // mono
    h[24..28].copy_from_slice(&sample_rate.to_le_bytes());
    h[28..32].copy_from_slice(&byte_rate.to_le_bytes());
    h[32..34].copy_from_slice(&2u16.to_le_bytes()); // block align
    h[34..36].copy_from_slice(&16u16.to_le_bytes()); // bits per sample
    h[36..40].copy_from_slice(b"data");
    h[40..44].copy_from_slice(&data_bytes.to_le_bytes());
    h
}

// ── Offline extractive summary & Q&A + optional agent runner ────────────────

fn split_sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in text.chars() {
        cur.push(ch);
        if matches!(ch, '.' | '!' | '?') {
            let trimmed = cur.trim();
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
            cur.clear();
        }
    }
    let tail = cur.trim();
    if !tail.is_empty() {
        out.push(tail.to_string());
    }
    out
}

fn extract_due(sentence: &str) -> String {
    let norm = normalize_text(sentence);
    for (pat, label) in [
        ("do poniedzialku", "poniedziałek"),
        ("do wtorku", "wtorek"),
        ("do srody", "środa"),
        ("do czwartku", "czwartek"),
        ("do piatku", "piątek"),
        ("do soboty", "sobota"),
        ("do niedzieli", "niedziela"),
        ("do jutra", "jutro"),
        ("na jutro", "jutro"),
        ("dzisiaj", "dzisiaj"),
        ("dzis", "dzisiaj"),
        ("w tym tygodniu", "ten tydzień"),
        ("do konca tygodnia", "koniec tygodnia"),
        ("by monday", "Monday"),
        ("by tuesday", "Tuesday"),
        ("by wednesday", "Wednesday"),
        ("by thursday", "Thursday"),
        ("by friday", "Friday"),
        ("tomorrow", "tomorrow"),
        ("today", "today"),
    ] {
        if norm.contains(pat) {
            return label.into();
        }
    }
    String::new()
}

/// Deterministic offline Polish/English extractive summary (no network).
pub fn extractive_summary(rec: &TranscriptionRecord) -> TranscriptionSummary {
    let decision_cues = [
        "ustalilismy",
        "decyzja",
        "zdecydowalismy",
        "wybieramy",
        "zatwierdzamy",
        "robimy to",
        "zgoda",
        "zostajemy przy",
        "decided",
        "agreed",
        "we chose",
    ];
    let task_cues = [
        "trzeba",
        "musimy",
        "zrobie",
        "zrobi ",
        "przygotuje",
        "naprawie",
        "naprawi",
        "sprawdze",
        "sprawdzi",
        "wysle",
        "dodam",
        "utworz",
        "todo",
        "zadanie",
        "need to",
        "action item",
        "will fix",
        "will prepare",
        "will send",
    ];

    let mut decisions = Vec::new();
    let mut tasks = Vec::new();
    let mut open_questions = Vec::new();
    let mut overview_parts = Vec::new();

    for seg in &rec.segments {
        let speaker = rec
            .speakers
            .get(&seg.speaker_id)
            .map(String::as_str)
            .unwrap_or(&seg.speaker_id);
        for sentence in split_sentences(&seg.text) {
            let norm = normalize_text(&sentence);
            if norm.len() < 4 {
                continue;
            }
            if overview_parts.len() < 3 {
                overview_parts.push(sentence.clone());
            }
            if sentence.ends_with('?') && open_questions.len() < 12 {
                let q = format!("{speaker}: {sentence}");
                if !open_questions.contains(&q) {
                    open_questions.push(q);
                }
            }
            if decision_cues.iter().any(|c| norm.contains(c)) && decisions.len() < 12 {
                let d = sentence.clone();
                if !decisions.contains(&d) {
                    decisions.push(d);
                }
            }
            if task_cues.iter().any(|c| norm.contains(c)) && tasks.len() < 20 {
                let idx = tasks.len() + 1;
                tasks.push(TranscriptionTask {
                    id: format!("task-{idx}"),
                    owner: speaker.to_string(),
                    title: clip_chars(&sentence, 180),
                    due: extract_due(&sentence),
                    status: TranscriptionTaskStatus::Open,
                });
            }
        }
    }

    let overview = if overview_parts.is_empty() {
        "Brak rozpoznanej mowy do podsumowania.".into()
    } else {
        clip_chars(&overview_parts.join(" "), 380)
    };

    TranscriptionSummary {
        overview,
        decisions,
        tasks,
        open_questions,
        model_used: "local-extractive (offline)".into(),
        generated_ms: now_ms(),
    }
}

fn search_words(normalized: &str) -> impl Iterator<Item = &str> {
    normalized
        .split(|ch: char| !ch.is_alphanumeric())
        .filter(|w| !w.is_empty())
}

fn short_inflection_stem(word: &str) -> &str {
    // Conservative fallback for simple Polish endings, not a lemmatizer.
    // Keep numbers/short words intact and rank literal words above stems.
    if word.len() >= 6 && word.bytes().all(|b| b.is_ascii_lowercase()) {
        word.strip_suffix(['a', 'e', 'i', 'o', 'u', 'y'])
            .unwrap_or(word)
    } else {
        word
    }
}

pub fn extractive_answer(rec: &TranscriptionRecord, question: &str) -> TranscriptionAnswer {
    let q_norm = normalize_text(question);
    let words: Vec<&str> = search_words(&q_norm)
        .filter(|word| {
            word.len() >= 3
                && !matches!(
                    *word,
                    "kiedy" | "gdzie" | "czy" | "kto" | "jaki" | "jaka" | "jakie" | "jak" | "ile"
                )
        })
        .collect();
    if words.is_empty() {
        return TranscriptionAnswer {
            answer: "Wpisz konkretne pytanie o treść transkrypcji.".into(),
            model_used: "local-extractive (offline)".into(),
            citations: Vec::new(),
        };
    }

    let mut scored: Vec<(usize, &TranscriptionSegment)> =
        rec.segments
            .iter()
            .map(|seg| {
                let norm = normalize_text(&seg.text);
                let tokens: Vec<&str> = search_words(&norm).collect();
                let hits = words
                    .iter()
                    .map(|word| {
                        if tokens.contains(word) {
                            2
                        } else if tokens.iter().any(|token| {
                            short_inflection_stem(token) == short_inflection_stem(word)
                        }) {
                            1
                        } else {
                            0
                        }
                    })
                    .sum::<usize>();
                (hits, seg)
            })
            .filter(|(hits, _)| *hits > 0)
            .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.start_ms.cmp(&b.1.start_ms)));
    scored.truncate(4);

    if scored.is_empty() {
        return TranscriptionAnswer {
            answer: "Nie znaleziono pasujących fragmentów w tej transkrypcji.".into(),
            model_used: "local-extractive (offline)".into(),
            citations: Vec::new(),
        };
    }

    let mut citations = Vec::new();
    let mut lines = Vec::new();
    for (_, seg) in scored {
        let ts = format_timestamp(seg.start_ms);
        let speaker = rec
            .speakers
            .get(&seg.speaker_id)
            .map(String::as_str)
            .unwrap_or(&seg.speaker_id);
        citations.push(ts.clone());
        lines.push(format!("[{ts}] {speaker}: {}", seg.text.trim()));
    }
    TranscriptionAnswer {
        answer: lines.join("\n"),
        model_used: "local-extractive (offline)".into(),
        citations,
    }
}

fn build_summary_prompt(rec: &TranscriptionRecord) -> String {
    let mut transcript = String::new();
    for seg in &rec.segments {
        let speaker = rec
            .speakers
            .get(&seg.speaker_id)
            .map(String::as_str)
            .unwrap_or(&seg.speaker_id);
        let line = format!(
            "[{}] {}: {}\n",
            format_timestamp(seg.start_ms),
            speaker,
            seg.text.trim()
        );
        if transcript.chars().count() + line.chars().count() > MAX_AGENT_PROMPT_CHARS {
            transcript.push_str("\n[...obcięto dalszą część transkrypcji...]\n");
            break;
        }
        transcript.push_str(&line);
    }
    format!(
        "Przeanalizuj poniższą transkrypcję rozmowy. Odpowiedz WYŁĄCZNIE poprawnym obiektem JSON bez dodatkowego tekstu:\n\
         {{\"overview\":\"krótkie streszczenie po polsku\",\"decisions\":[\"...\"],\"tasks\":[{{\"owner\":\"kto\",\"title\":\"co\",\"due\":\"do kiedy lub puste\"}}],\"openQuestions\":[\"...\"]}}\n\n\
         Tytuł: {}\n\nTranskrypcja:\n{transcript}",
        rec.title
    )
}

fn build_ask_prompt(rec: &TranscriptionRecord, question: &str) -> String {
    let mut transcript = String::new();
    for seg in &rec.segments {
        let speaker = rec
            .speakers
            .get(&seg.speaker_id)
            .map(String::as_str)
            .unwrap_or(&seg.speaker_id);
        let line = format!(
            "[{}] {}: {}\n",
            format_timestamp(seg.start_ms),
            speaker,
            seg.text.trim()
        );
        if transcript.chars().count() + line.chars().count() > MAX_AGENT_PROMPT_CHARS {
            break;
        }
        transcript.push_str(&line);
    }
    format!(
        "Odpowiedz krótko po polsku na pytanie użytkownika wyłącznie na podstawie poniższej transkrypcji. \
         Podawaj znaczniki czasu [MM:SS] przy faktach.\n\nPytanie: {question}\n\nTranskrypcja:\n{transcript}"
    )
}

pub fn parse_summary_json(raw: &str, model_used: &str) -> TranscriptionSummary {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct RawTask {
        #[serde(default)]
        owner: String,
        #[serde(default)]
        title: String,
        #[serde(default)]
        due: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct RawSummary {
        #[serde(default)]
        overview: String,
        #[serde(default)]
        decisions: Vec<String>,
        #[serde(default)]
        tasks: Vec<RawTask>,
        #[serde(default)]
        open_questions: Vec<String>,
    }

    let trimmed = raw.trim();
    let candidate = extract_json_object(trimmed).unwrap_or(trimmed);
    if let Ok(parsed) = serde_json::from_str::<RawSummary>(candidate) {
        let tasks = parsed
            .tasks
            .into_iter()
            .filter(|t| !t.title.trim().is_empty())
            .enumerate()
            .map(|(i, t)| TranscriptionTask {
                id: format!("task-{}", i + 1),
                owner: t.owner.trim().to_string(),
                title: t.title.trim().to_string(),
                due: t.due.trim().to_string(),
                status: TranscriptionTaskStatus::Open,
            })
            .collect();
        return TranscriptionSummary {
            overview: parsed.overview.trim().to_string(),
            decisions: parsed
                .decisions
                .into_iter()
                .map(|d| d.trim().to_string())
                .filter(|d| !d.is_empty())
                .collect(),
            tasks,
            open_questions: parsed
                .open_questions
                .into_iter()
                .map(|q| q.trim().to_string())
                .filter(|q| !q.is_empty())
                .collect(),
            model_used: model_used.to_string(),
            generated_ms: now_ms(),
        };
    }

    TranscriptionSummary {
        overview: clip_chars(trimmed, 2000),
        decisions: Vec::new(),
        tasks: Vec::new(),
        open_questions: Vec::new(),
        model_used: format!("{model_used} (tekst)"),
        generated_ms: now_ms(),
    }
}

fn extract_json_object(text: &str) -> Option<&str> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    (end >= start).then_some(&text[start..=end])
}

fn summarize_record_with(
    rec: &TranscriptionRecord,
    agent: SummaryAgent,
    allow_cloud: bool,
    run: impl FnOnce(SummaryAgent, String) -> Result<String, String>,
) -> Result<TranscriptionSummary, String> {
    if agent == SummaryAgent::Local {
        // Offline is literal: never send transcript text to a configured
        // LAN, loopback or redirecting HTTP endpoint without consent.
        return Ok(extractive_summary(rec));
    }
    if !allow_cloud {
        return Err(tr!(
            "Podsumowanie przez model w chmurze wymaga wyraźnej zgody.",
            "Summarizing with a cloud agent requires explicit consent."
        )
        .into());
    }
    let prompt = build_summary_prompt(rec);
    let reply = run(agent, prompt)?;
    Ok(parse_summary_json(&reply, agent.id()))
}

fn answer_question_with(
    rec: &TranscriptionRecord,
    question: &str,
    agent: SummaryAgent,
    allow_cloud: bool,
    run: impl FnOnce(SummaryAgent, String) -> Result<String, String>,
) -> Result<TranscriptionAnswer, String> {
    if question.trim().is_empty() {
        return Err("Pytanie nie może być puste.".into());
    }
    if agent == SummaryAgent::Local {
        return Ok(extractive_answer(rec, question));
    }
    if !allow_cloud {
        return Err(tr!(
            "Pytanie do modelu w chmurze wymaga wyraźnej zgody.",
            "Asking a cloud agent requires explicit consent."
        )
        .into());
    }
    let prompt = build_ask_prompt(rec, question);
    let reply = run(agent, prompt)?;
    Ok(TranscriptionAnswer {
        answer: reply.trim().to_string(),
        model_used: agent.id().into(),
        citations: Vec::new(),
    })
}

// ── Live session controller ─────────────────────────────────────────────────

struct ActiveSession {
    id: String,
    running: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
    started_at: Instant,
    paused_at: Option<Instant>,
    paused_total: Duration,
    stopped_elapsed_ms: Option<u64>,
    pending_jobs: Arc<CaptureDrain>,
    gate: Arc<CaptureGate>,
    diarize: bool,
    diarizer: Diarizer,
    record: TranscriptionRecord,
    partial_text: String,
    partial_channel: String,
    chunk_count: u64,
    dropped_chunks: u64,
    audio_warning: Option<String>,
}

impl ActiveSession {
    fn active_elapsed_ms(&self) -> u64 {
        if let Some(elapsed) = self.stopped_elapsed_ms {
            return elapsed;
        }
        let mut paused = self.paused_total;
        if let Some(p) = self.paused_at {
            paused += p.elapsed();
        }
        self.started_at.elapsed().saturating_sub(paused).as_millis() as u64
    }
}

pub struct TranscriptionState {
    support: PathBuf,
    // Serializes archive mutations and the transition from live to archived.
    // Never hold it while waiting for STT, a dialog, or a cloud response.
    inner: Mutex<Inner>,
}

struct Inner {
    system_audio: Option<SystemAudioSupport>,
    phase: TranscriptionPhase,
    active: Option<ActiveSession>,
    last_record_id: Option<String>,
    consent: StartConsent,
}

impl TranscriptionState {
    pub fn new(support: &Path) -> Self {
        let settings = load_settings(support);
        let _ = prune_expired(support, settings.retention_days, now_ms());
        Self {
            support: support.to_path_buf(),
            inner: Mutex::new(Inner {
                system_audio: None,
                phase: TranscriptionPhase::Idle,
                active: None,
                last_record_id: None,
                consent: StartConsent::default(),
            }),
        }
    }

    fn with_finished_archive<T>(
        &self,
        id: &str,
        action: impl FnOnce(&Path) -> Result<T, String>,
    ) -> Result<T, String> {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        require_finished(&g, id)?;
        action(&self.support)
    }

    fn read_finished(&self, id: &str) -> Result<TranscriptionRecord, String> {
        self.with_finished_archive(id, |support| load_record(support, id))
    }

    fn edit_finished<T>(
        &self,
        id: &str,
        update: impl FnOnce(&mut TranscriptionRecord) -> Result<T, String>,
    ) -> Result<(TranscriptionRecord, T), String> {
        self.with_finished_archive(id, |support| {
            let mut record = load_record(support, id)?;
            let result = update(&mut record)?;
            save_record(support, &record)?;
            Ok((record, result))
        })
    }

    fn commit_summary(
        &self,
        snapshot: &TranscriptionRecord,
        summary: TranscriptionSummary,
        authorize: impl FnOnce() -> Result<(), String>,
    ) -> Result<TranscriptionRecord, String> {
        self.edit_finished(&snapshot.id, |current| {
            authorize()?;
            if current != snapshot {
                return Err(
                    "Transkrypcja zmieniła się podczas podsumowania. Spróbuj ponownie.".into(),
                );
            }
            current.summary = Some(summary);
            Ok(())
        })
        .map(|(record, ())| record)
    }

    fn delete_finished(&self, id: &str) -> Result<(), String> {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        require_finished(&g, id)?;
        delete_record(&self.support, id)?;
        if g.last_record_id.as_deref() == Some(id) {
            g.last_record_id = None;
        }
        Ok(())
    }

    fn prune_if_idle(&self, g: &mut Inner) {
        if g.active.is_none() {
            let settings = load_settings(&self.support);
            let removed = prune_expired(&self.support, settings.retention_days, now_ms());
            if removed > 0
                && g.last_record_id
                    .as_ref()
                    .is_some_and(|id| !record_json_path(&self.support, id).is_file())
            {
                g.last_record_id = None;
            }
        }
    }

    // Probe on an explicit request or before starting, never for every STT
    // update, and never hold the archive lock while waiting for audio tools.
    fn refresh_system_audio(&self) -> SystemAudioSupport {
        let sys = system_audio::support_status();
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).system_audio = Some(sys.clone());
        sys
    }

    fn status(&self) -> TranscriptionLiveStatus {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let sys = if let Some(sys) = &g.system_audio {
            sys.clone()
        } else {
            drop(g);
            let sys = self.refresh_system_audio();
            g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            sys
        };
        if let Some(act) = &g.active {
            TranscriptionLiveStatus {
                phase: g.phase,
                session_id: Some(act.id.clone()),
                title: act.record.title.clone(),
                source: act.record.source,
                diarize: act.diarize,
                save_audio: act.record.audio_path.is_some(),
                project_path: act.record.project_path.clone(),
                started_ms: act.record.created_ms,
                elapsed_ms: act.active_elapsed_ms(),
                paused: act.paused.load(Ordering::Acquire),
                partial_text: act.partial_text.clone(),
                partial_channel: act.partial_channel.clone(),
                segments: act.record.segments.clone(),
                speakers: act.record.speakers.clone(),
                chunk_count: act.chunk_count,
                dropped_chunks: act.dropped_chunks,
                audio_warning: act.audio_warning.clone(),
                last_record_id: g.last_record_id.clone(),
                system_audio: sys,
            }
        } else {
            let s = load_settings(&self.support);
            TranscriptionLiveStatus {
                phase: g.phase,
                session_id: None,
                title: String::new(),
                source: s.default_source,
                diarize: s.diarize,
                save_audio: s.save_audio,
                project_path: s.default_project_path,
                started_ms: 0,
                elapsed_ms: 0,
                paused: false,
                partial_text: String::new(),
                partial_channel: String::new(),
                segments: Vec::new(),
                speakers: BTreeMap::new(),
                chunk_count: 0,
                dropped_chunks: 0,
                audio_warning: None,
                last_record_id: g.last_record_id.clone(),
                system_audio: sys,
            }
        }
    }
}

pub fn setup(app: &AppHandle, support: &Path) {
    app.manage(TranscriptionState::new(support));
}

pub fn is_active(app: &AppHandle) -> bool {
    app.try_state::<TranscriptionState>().is_some_and(|st| {
        st.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .active
            .is_some()
    })
}

pub(super) fn is_cancelled(app: &AppHandle, session_id: &str) -> bool {
    let Some(st) = app.try_state::<TranscriptionState>() else {
        return true;
    };
    let g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
    match &g.active {
        Some(act) if act.id == session_id => act.cancelled.load(Ordering::Acquire),
        _ => true,
    }
}

pub(super) fn report_error(app: &AppHandle, message: &str) {
    if unlocked(app).is_ok() {
        let _ = app.emit_to("main", "transcription://error", message);
    }
    super::error(app, message.to_string());
}

fn emit_status(app: &AppHandle) {
    if unlocked(app).is_err() {
        return;
    }
    let Some(st) = app.try_state::<TranscriptionState>() else {
        return;
    };
    let snapshot = st.status();
    let _ = app.emit_to("main", UPDATE_EVENT, &snapshot);
    update_window_title(app, snapshot.phase);
}

fn update_window_title(app: &AppHandle, phase: TranscriptionPhase) {
    if let Some(w) = crate::main_window(app) {
        let base = if crate::env::is_dev() {
            crate::env::DEV_PRODUCT_NAME
        } else {
            "desk"
        };
        let title = match phase {
            TranscriptionPhase::Recording => format!("● REC - {base}"),
            TranscriptionPhase::Paused => format!("⏸ PAUZA - {base}"),
            TranscriptionPhase::Summarizing => format!("… PODSUMOWANIE - {base}"),
            TranscriptionPhase::Idle => base.to_string(),
        };
        let _ = w.set_title(&title);
    }
}

pub(super) fn finish_stt_job(
    app: &AppHandle,
    session_id: &str,
    epoch: u64,
    channel: AudioChannel,
    start_ms: u64,
    end_ms: u64,
    text: Option<String>,
    embedding: Option<Embedding>,
    partial: bool,
) {
    if unlocked(app).is_err() {
        return;
    }
    let Some(st) = app.try_state::<TranscriptionState>() else {
        return;
    };
    let mut voice_cmd = None;
    {
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        let Some(act) = g.active.as_mut() else {
            return;
        };
        if act.id != session_id || act.cancelled.load(Ordering::Acquire) || !act.gate.accepts(epoch)
        {
            return;
        }
        if partial {
            if let Some(t) = text {
                act.partial_text = t;
                act.partial_channel = channel.as_str().into();
            }
        } else {
            act.partial_text.clear();
            act.partial_channel.clear();
            if let Some(t) = text {
                if channel == AudioChannel::Mic
                    && let Some(cmd) = super::stt::agent_text(&t)
                    && parse_voice_command(cmd).is_some()
                {
                    voice_cmd = Some(cmd.to_string());
                }
                let speaker_id = act.diarizer.assign(channel, embedding);
                act.record.speakers = act.diarizer.speakers().clone();
                let seg_id = act.record.segments.len() as u64 + 1;
                act.record.segments.push(TranscriptionSegment {
                    id: seg_id,
                    start_ms,
                    end_ms: end_ms.max(start_ms),
                    speaker_id,
                    channel: channel.as_str().into(),
                    text: t,
                });
                act.record.duration_ms = act.active_elapsed_ms().max(end_ms);
                act.chunk_count = act.chunk_count.saturating_add(1);
                // Serialize persistence with stop/rename: no stale snapshot
                // can overwrite a final archive or a renamed speaker.
                if let Err(e) = save_record(&st.support, &act.record) {
                    act.audio_warning = Some(format!("Nie zapisano fragmentu: {e}"));
                    act.gate.seal();
                    act.running.store(false, Ordering::Release);
                }
            }
        }
    }
    emit_status(app);
    if let Some(cmd) = voice_cmd {
        on_agent_command(app, &cmd);
    }
}

/// Handle `"desk, transkrypcja"` / `"hej desk, transkrypcja"` / `"desk, koniec transkrypcji"`.
/// Always executes start/stop on a short background thread so the STT worker never deadlocks.
pub(super) fn on_agent_command(app: &AppHandle, command: &str) {
    let Some(cmd) = parse_voice_command(command) else {
        return;
    };
    let handle = app.clone();
    match cmd {
        VoiceCommand::Start => {
            if is_active(app) || unlocked(app).is_err() {
                return;
            }
            // Voice activation opens the reminder; a human acknowledges it.
            let _ = app.emit_to("main", "transcription://start-request", ());
        }
        VoiceCommand::Stop => {
            if !is_active(app) {
                return;
            }
            let _ = thread::Builder::new()
                .name("transcription-cmd-stop".into())
                .spawn(move || {
                    let _ = stop_session(&handle);
                });
        }
        VoiceCommand::Pause => {
            let _ = pause_session(app);
        }
        VoiceCommand::Resume => {
            let _ = resume_session(app);
        }
    }
}

pub fn cancel(app: &AppHandle) {
    let Some(st) = app.try_state::<TranscriptionState>() else {
        return;
    };
    let saved = {
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.consent.clear();
        let Some(mut act) = g.active.take() else {
            return;
        };
        act.gate.seal();
        act.gate.pause();
        act.cancelled.store(true, Ordering::Release);
        act.running.store(false, Ordering::Release);
        act.record.duration_ms = act.active_elapsed_ms().max(act.record.duration_ms);
        let saved = save_record(&st.support, &act.record);
        g.phase = TranscriptionPhase::Idle;
        g.last_record_id = Some(act.id);
        saved
    };
    if let Err(e) = saved {
        report_error(app, &format!("Nie zapisano końca transkrypcji: {e}"));
    }
    emit_status(app);
}

#[allow(clippy::too_many_arguments)]
fn start_session(
    app: &AppHandle,
    title: Option<String>,
    source: Option<AudioSource>,
    diarize: Option<bool>,
    save_audio: Option<bool>,
    project_path: Option<String>,
) -> Result<TranscriptionLiveStatus, String> {
    let lock = app.state::<crate::lock::Lock>();
    let lock_epoch = lock.begin_unlocked()?;
    let st = app.state::<TranscriptionState>();
    let settings = load_settings(&st.support);
    if !super::stt::Stt::has_local_model(app) {
        return Err(super::stt::Stt::readiness_error(app));
    }

    let chosen_source = source.unwrap_or(settings.default_source);
    if chosen_source == AudioSource::MicAndSystem {
        let sys = st.refresh_system_audio();
        if !sys.supported {
            emit_status(app);
            return Err(sys.note.into());
        }
    }
    let chosen_diarize = diarize.unwrap_or(settings.diarize);
    let chosen_save_audio = save_audio.unwrap_or(settings.save_audio);
    let chosen_project = project_path
        .or(settings.default_project_path)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let now = now_ms();
    let id = make_id(now);
    let clean_title = title
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| clip_chars(&s, MAX_TITLE_LEN))
        .unwrap_or_else(|| default_title(now));
    let md_path = record_md_path(&st.support, &id);
    let wav_path = chosen_save_audio.then(|| record_wav_path(&st.support, &id));

    let record = TranscriptionRecord {
        id: id.clone(),
        title: clean_title,
        created_ms: now,
        duration_ms: 0,
        source: chosen_source,
        project_path: chosen_project,
        markdown_path: md_path.display().to_string(),
        audio_path: wav_path.as_ref().map(|p| p.display().to_string()),
        speakers: BTreeMap::new(),
        segments: Vec::new(),
        summary: None,
        saved: false,
    };

    let running = Arc::new(AtomicBool::new(true));
    let paused = Arc::new(AtomicBool::new(false));
    let cancelled = Arc::new(AtomicBool::new(false));
    let pending_jobs = Arc::new(CaptureDrain::new());
    let gate = Arc::new(CaptureGate::default());

    {
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.active.is_some() {
            return Err("Transkrypcja już trwa.".into());
        }
        lock.still_unlocked(lock_epoch)?;
        if !g.consent.consume() {
            return Err("Przed każdym rozpoczęciem uprzedź rozmówców i potwierdź przypomnienie o prywatności.".into());
        }
        // Keep a racing stop/lock from finalizing a newer snapshot before the
        // initial archive has been written.
        save_record(&st.support, &record)?;
        g.phase = TranscriptionPhase::Recording;
        g.active = Some(ActiveSession {
            id: id.clone(),
            running: running.clone(),
            paused,
            cancelled: cancelled.clone(),
            started_at: Instant::now(),
            paused_at: None,
            paused_total: Duration::ZERO,
            stopped_elapsed_ms: None,
            pending_jobs: pending_jobs.clone(),
            gate: gate.clone(),
            diarize: chosen_diarize,
            diarizer: Diarizer::new(chosen_diarize, chosen_source == AudioSource::MicAndSystem),
            record,
            partial_text: String::new(),
            partial_channel: String::new(),
            chunk_count: 0,
            dropped_chunks: 0,
            audio_warning: None,
        });
    }
    // A start that failed validation must not stop unrelated dictation.
    super::stop(app, false);

    let handle = app.clone();
    let session_id = id.clone();
    let thread_res = thread::Builder::new()
        .name("voice-transcription".into())
        .spawn(move || {
            let res = run_capture_loop(
                &handle,
                &session_id,
                chosen_source,
                wav_path.as_deref(),
                &running,
                &cancelled,
                &pending_jobs,
                &gate,
            );
            pending_jobs.complete(); // capture closed and final tail submitted
            if let Err(e) = res
                && !cancelled.load(Ordering::Acquire)
            {
                report_error(&handle, &e);
                if chosen_source == AudioSource::MicAndSystem {
                    handle.state::<TranscriptionState>().refresh_system_audio();
                }
                if !is_cancelled(&handle, &session_id) {
                    let _ = stop_session(&handle);
                }
            }
        });

    if let Err(e) = thread_res {
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.active.as_ref().is_some_and(|act| act.id == id) {
            g.active = None;
            g.phase = TranscriptionPhase::Idle;
        }
        return Err(e.to_string());
    }

    emit_status(app);
    Ok(st.status())
}

#[allow(clippy::too_many_arguments)]
fn run_capture_loop(
    app: &AppHandle,
    session_id: &str,
    source: AudioSource,
    wav_path: Option<&Path>,
    running: &Arc<AtomicBool>,
    cancelled: &Arc<AtomicBool>,
    pending_jobs: &Arc<CaptureDrain>,
    gate: &Arc<CaptureGate>,
) -> Result<(), String> {
    if !running.load(Ordering::Acquire) || unlocked(app).is_err() {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    mic::permission()?;
    if !running.load(Ordering::Acquire) || unlocked(app).is_err() {
        return Ok(());
    }

    let (mic_tx, mic_rx) = mpsc::sync_channel::<Result<AudioFrame<Block>, String>>(16);
    let (mic_stream, mic_rate) = mic::open_input_stream(mic_tx, gate.clone())?;
    use cpal::traits::StreamTrait;
    let (sys_tx, sys_rx) = mpsc::sync_channel::<AudioFrame<Vec<f32>>>(16);
    // Never silently replace requested system audio with microphone-only.
    let mut sys_stream = if source == AudioSource::MicAndSystem {
        let opened = SystemAudioStream::start(sys_tx, gate.clone());
        if gate.is_sealed() {
            return Ok(());
        }
        Some(opened?)
    } else {
        None
    };
    mic_stream
        .play()
        .map_err(|e| format!("Nie udało się uruchomić mikrofonu: {e}"))?;
    let mut wav = wav_path.map(|p| WavWriter::create(p, RATE)).transpose()?;
    let mut mic_vad = Vad::new(mic_rate);
    let mut sys_vad = Vad::new(RATE);
    let mut sys_rem = Vec::new();
    let mut capture_epoch = gate.epoch();
    let stt = app.state::<Stt>();
    let mut next_tick = Instant::now() + Duration::from_secs(1);

    let submit_chunk = |channel: AudioChannel, samples: Vec<f32>, partial: bool, epoch: u64| {
        if samples.is_empty() || cancelled.load(Ordering::Acquire) || !gate.accepts(epoch) {
            return;
        }
        let duration_ms = samples.len() as u64 * 1000 / RATE as u64;
        let (start_ms, end_ms) = {
            let st = app.state::<TranscriptionState>();
            let g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(act) = g.active.as_ref() else {
                return;
            };
            if act.id != session_id {
                return;
            }
            let end_ms = act.active_elapsed_ms();
            (end_ms.saturating_sub(duration_ms), end_ms)
        };
        let embedding = if partial {
            None
        } else {
            extract_embedding(&samples, RATE)
        };
        if !partial {
            pending_jobs.submit();
        }
        if stt
            .submit_transcript(TranscriptJob {
                app: app.clone(),
                session_id: session_id.to_string(),
                epoch,
                drain: pending_jobs.clone(),
                channel,
                start_ms,
                end_ms,
                samples,
                embedding,
                partial,
            })
            .is_err()
            && !partial
        {
            pending_jobs.complete();
            let st = app.state::<TranscriptionState>();
            let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(act) = g.active.as_mut()
                && act.id == session_id
            {
                act.dropped_chunks = act.dropped_chunks.saturating_add(1);
                act.audio_warning = Some(
                    "Kolejka rozpoznawania była pełna. Część mowy nie została spisana.".into(),
                );
            }
        }
    };

    let capture_result = (|| -> Result<(), String> {
        while running.load(Ordering::Acquire) {
            if let Some(error) = sys_stream.as_mut().and_then(SystemAudioStream::poll_error) {
                return Err(error);
            }
            let current_epoch = gate.epoch();
            if capture_epoch != current_epoch {
                // Invalidate queued audio, VAD pre-roll and unfinished speech
                // even when pause/resume occurs between two capture ticks.
                capture_epoch = current_epoch;
                mic_vad = Vad::new(mic_rate);
                sys_vad = Vad::new(RATE);
                sys_rem.clear();
            }
            match mic_rx.recv_timeout(Duration::from_millis(30)) {
                Ok(Ok(frame)) if gate.accepts(frame.epoch) && frame.epoch == capture_epoch => {
                    let block = frame.data;
                    let (_, speech) = mic_vad.push(block);
                    if let Some(w) = wav.as_mut() {
                        w.push_f32(&mic::resample(&block, mic_rate))?;
                    }
                    if let Some(audio) = speech {
                        submit_chunk(
                            AudioChannel::Mic,
                            mic::resample(&audio, mic_rate),
                            false,
                            capture_epoch,
                        );
                    } else if let Some(audio) = mic_vad.partial() {
                        submit_chunk(
                            AudioChannel::Mic,
                            mic::resample(audio, mic_rate),
                            true,
                            capture_epoch,
                        );
                    }
                }
                Ok(Ok(_)) => {}
                Ok(Err(e)) => return Err(e),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("Mikrofon zakończył pracę.".into());
                }
            }
            while let Ok(frame) = sys_rx.try_recv() {
                if !gate.accepts(frame.epoch) || frame.epoch != capture_epoch {
                    continue;
                }
                sys_rem.extend_from_slice(&frame.data);
                while sys_rem.len() >= N {
                    let mut block = [0.0f32; N];
                    block.copy_from_slice(&sys_rem[..N]);
                    sys_rem.drain(..N);
                    let (_, speech) = sys_vad.push(block);
                    if let Some(audio) = speech {
                        submit_chunk(AudioChannel::System, audio, false, capture_epoch);
                    } else if let Some(audio) = sys_vad.partial() {
                        submit_chunk(AudioChannel::System, audio.to_vec(), true, capture_epoch);
                    }
                }
            }
            if Instant::now() >= next_tick {
                emit_status(app);
                next_tick = Instant::now() + Duration::from_secs(1);
            }
        }
        Ok(())
    })();
    gate.seal();
    drop(mic_stream);
    drop(sys_stream);
    if !cancelled.load(Ordering::Acquire) && gate.accepts(capture_epoch) {
        for frame in mic_rx.try_iter().flatten() {
            if frame.epoch != capture_epoch || !gate.accepts(frame.epoch) {
                continue;
            }
            if let Some(w) = wav.as_mut() {
                w.push_f32(&mic::resample(&frame.data, mic_rate))?;
            }
            let (_, speech) = mic_vad.push(frame.data);
            if let Some(audio) = speech {
                submit_chunk(
                    AudioChannel::Mic,
                    mic::resample(&audio, mic_rate),
                    false,
                    capture_epoch,
                );
            }
        }
        for frame in sys_rx.try_iter() {
            if frame.epoch != capture_epoch || !gate.accepts(frame.epoch) {
                continue;
            }
            sys_rem.extend_from_slice(&frame.data);
        }
        while sys_rem.len() >= N {
            let mut block = [0.0f32; N];
            block.copy_from_slice(&sys_rem[..N]);
            sys_rem.drain(..N);
            let (_, speech) = sys_vad.push(block);
            if let Some(audio) = speech {
                submit_chunk(AudioChannel::System, audio, false, capture_epoch);
            }
        }
        // Keep the last partial system block instead of dropping its final words.
        if !sys_rem.is_empty() {
            let mut block = [0.0f32; N];
            block[..sys_rem.len()].copy_from_slice(&sys_rem);
            let (_, speech) = sys_vad.push(block);
            if let Some(audio) = speech {
                submit_chunk(AudioChannel::System, audio, false, capture_epoch);
            }
        }
        if let Some(audio) = mic_vad.finish() {
            submit_chunk(
                AudioChannel::Mic,
                mic::resample(&audio, mic_rate),
                false,
                capture_epoch,
            );
        }
        if let Some(audio) = sys_vad.finish() {
            submit_chunk(AudioChannel::System, audio, false, capture_epoch);
        }
    }
    if let Some(w) = wav {
        w.finish(RATE)?;
    }
    capture_result
}

fn pause_session(app: &AppHandle) -> Result<TranscriptionLiveStatus, String> {
    unlocked(app)?;
    let st = app.state::<TranscriptionState>();
    {
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        let Some(act) = g.active.as_mut() else {
            return Err("Brak aktywnej transkrypcji.".into());
        };
        if !act.running.load(Ordering::Acquire) {
            return Err("Transkrypcja kończy pracę.".into());
        }
        act.gate.pause();
        act.partial_text.clear();
        act.partial_channel.clear();
        if !act.paused.swap(true, Ordering::AcqRel) {
            act.paused_at = Some(Instant::now());
        }
        g.phase = TranscriptionPhase::Paused;
    }
    emit_status(app);
    Ok(st.status())
}

fn resume_session(app: &AppHandle) -> Result<TranscriptionLiveStatus, String> {
    unlocked(app)?;
    let st = app.state::<TranscriptionState>();
    {
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        let Some(act) = g.active.as_mut() else {
            return Err("Brak aktywnej transkrypcji.".into());
        };
        if !act.running.load(Ordering::Acquire) {
            return Err("Transkrypcja kończy pracę.".into());
        }
        act.gate.resume();
        if act.paused.swap(false, Ordering::AcqRel)
            && let Some(since) = act.paused_at.take()
        {
            act.paused_total += since.elapsed();
        }
        g.phase = TranscriptionPhase::Recording;
    }
    emit_status(app);
    Ok(st.status())
}

fn stop_session(app: &AppHandle) -> Result<TranscriptionRecord, String> {
    let st = app.state::<TranscriptionState>();
    let (pending_jobs, record_id) = {
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        let Some(act) = g.active.as_mut() else {
            return Err("Brak aktywnej transkrypcji.".into());
        };
        act.stopped_elapsed_ms = Some(act.active_elapsed_ms());
        act.gate.seal();
        act.running.store(false, Ordering::Release);
        if let Some(since) = act.paused_at.take() {
            act.paused_total += since.elapsed();
        }
        let pending = (act.pending_jobs.clone(), act.id.clone());
        g.phase = TranscriptionPhase::Summarizing;
        pending
    };
    emit_status(app);

    // Capture owns a pending slot until it has submitted its final VAD tail.
    let drained = pending_jobs.wait(STT_FLUSH_TIMEOUT);

    let (rec, saved) = {
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !g.active.as_ref().is_some_and(|act| act.id == record_id) {
            unlocked(app)?;
            return load_record(&st.support, &record_id);
        }
        let mut act = g.active.take().expect("record id matched active session");
        act.record.duration_ms = act.active_elapsed_ms().max(act.record.duration_ms);
        // Finalize before other commands are permitted to edit/delete it.
        if act.record.summary.is_none() && !act.record.segments.is_empty() {
            act.record.summary = Some(extractive_summary(&act.record));
        }
        let saved = save_record(&st.support, &act.record);
        g.phase = TranscriptionPhase::Idle;
        g.last_record_id = Some(act.id);
        (act.record, saved)
    };
    emit_status(app);
    saved?;
    unlocked(app)?;
    if !drained {
        return Err("Zapisano rozpoznaną część rozmowy, ale końcówka nie zmieściła się w limicie czasu. Sprawdź archiwum.".into());
    }
    Ok(rec)
}

fn require_finished(g: &Inner, id: &str) -> Result<(), String> {
    if g.active.as_ref().is_some_and(|act| act.id == id) {
        return Err("Najpierw zakończ tę transkrypcję.".into());
    }
    Ok(())
}

// ── Tauri commands ──────────────────────────────────────────────────────────

#[tauri::command(async)]
pub fn transcription_status(
    lock: State<crate::lock::Lock>,
    st: State<TranscriptionState>,
) -> Result<TranscriptionLiveStatus, String> {
    let epoch = lock.begin_unlocked()?;
    st.refresh_system_audio();
    lock.still_unlocked(epoch)?;
    Ok(st.status())
}

#[tauri::command]
pub fn transcription_settings(
    lock: State<crate::lock::Lock>,
    st: State<TranscriptionState>,
) -> Result<TranscriptionSettings, String> {
    lock.require_unlocked()?;
    Ok(load_settings(&st.support))
}

#[tauri::command]
pub fn transcription_set_settings(
    app: AppHandle,
    st: State<TranscriptionState>,
    mut settings: TranscriptionSettings,
) -> Result<TranscriptionSettings, String> {
    let saved = {
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        unlocked(&app)?;
        settings.privacy_accepted = load_settings(&st.support).privacy_accepted;
        save_settings(&st.support, &settings)?;
        st.prune_if_idle(&mut g);
        load_settings(&st.support)
    };
    emit_status(&app);
    Ok(saved)
}

#[tauri::command]
pub fn transcription_accept_privacy(
    app: AppHandle,
    st: State<TranscriptionState>,
) -> Result<TranscriptionSettings, String> {
    let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
    unlocked(&app)?;
    if g.active.is_some() {
        return Err("Transkrypcja już trwa.".into());
    }
    let mut settings = load_settings(&st.support);
    settings.privacy_accepted = true;
    save_settings(&st.support, &settings)?;
    g.consent.grant();
    Ok(settings)
}

#[tauri::command(async)]
pub fn transcription_start(
    app: AppHandle,
    title: Option<String>,
    source: Option<AudioSource>,
    diarize: Option<bool>,
    save_audio: Option<bool>,
    project_path: Option<String>,
) -> Result<TranscriptionLiveStatus, String> {
    start_session(&app, title, source, diarize, save_audio, project_path)
}

#[tauri::command]
pub fn transcription_pause(app: AppHandle) -> Result<TranscriptionLiveStatus, String> {
    pause_session(&app)
}

#[tauri::command]
pub fn transcription_resume(app: AppHandle) -> Result<TranscriptionLiveStatus, String> {
    resume_session(&app)
}

#[tauri::command]
pub async fn transcription_stop(app: AppHandle) -> Result<TranscriptionRecord, String> {
    unlocked(&app)?;
    tauri::async_runtime::spawn_blocking(move || stop_session(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
pub fn transcription_list(
    lock: State<crate::lock::Lock>,
    st: State<TranscriptionState>,
    query: Option<String>,
) -> Result<Vec<TranscriptionListItem>, String> {
    let epoch = lock.begin_unlocked()?;
    {
        let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
        lock.still_unlocked(epoch)?;
        st.prune_if_idle(&mut g);
    }
    let records = list_records(&st.support, query.as_deref());
    lock.still_unlocked(epoch)?;
    Ok(records)
}

#[tauri::command(async)]
pub fn transcription_get(
    lock: State<crate::lock::Lock>,
    st: State<TranscriptionState>,
    id: String,
) -> Result<TranscriptionRecord, String> {
    let epoch = lock.begin_unlocked()?;
    let record = load_record(&st.support, &id)?;
    lock.still_unlocked(epoch)?;
    Ok(record)
}

#[tauri::command]
pub fn transcription_rename_speaker(
    app: AppHandle,
    st: State<TranscriptionState>,
    id: String,
    speaker_id: String,
    name: String,
) -> Result<TranscriptionRecord, String> {
    unlocked(&app)?;
    let clean = clip_chars(name.trim(), MAX_SPEAKER_NAME_LEN);
    if clean.is_empty() {
        return Err("Imię mówcy nie może być puste.".into());
    }
    // Keep live and archived renames ordered with STT and finalization.
    let mut g = st.inner.lock().unwrap_or_else(|e| e.into_inner());
    unlocked(&app)?;
    if let Some(act) = g.active.as_mut()
        && act.id == id
    {
        if !act.diarizer.rename(&speaker_id, &clean) {
            return Err("Nie znaleziono mówcy.".into());
        }
        act.record.speakers = act.diarizer.speakers().clone();
        let rec = act.record.clone();
        save_record(&st.support, &rec)?;
        drop(g);
        emit_status(&app);
        return Ok(rec);
    }
    let mut rec = load_record(&st.support, &id)?;
    if !rec.speakers.contains_key(&speaker_id) {
        return Err("Nie znaleziono mówcy.".into());
    }
    rec.speakers.insert(speaker_id, clean);
    save_record(&st.support, &rec)?;
    Ok(rec)
}

#[tauri::command]
pub fn transcription_update_title(
    app: AppHandle,
    st: State<TranscriptionState>,
    id: String,
    title: String,
) -> Result<TranscriptionRecord, String> {
    unlocked(&app)?;
    let clean = clip_chars(title.trim(), MAX_TITLE_LEN);
    if clean.is_empty() {
        return Err("Tytuł nie może być pusty.".into());
    }
    st.edit_finished(&id, |record| {
        unlocked(&app)?;
        record.title = clean;
        Ok(())
    })
    .map(|(record, ())| record)
}

#[tauri::command]
pub fn transcription_set_task_status(
    app: AppHandle,
    st: State<TranscriptionState>,
    id: String,
    task_id: String,
    status: TranscriptionTaskStatus,
) -> Result<TranscriptionRecord, String> {
    unlocked(&app)?;
    st.edit_finished(&id, |record| {
        unlocked(&app)?;
        let summary = record
            .summary
            .as_mut()
            .ok_or("Ta transkrypcja nie ma jeszcze podsumowania.")?;
        let task = summary
            .tasks
            .iter_mut()
            .find(|t| t.id == task_id)
            .ok_or("Nie znaleziono zadania.")?;
        task.status = status;
        Ok(())
    })
    .map(|(record, ())| record)
}

#[tauri::command]
pub async fn transcription_summarize(
    app: AppHandle,
    id: String,
    agent: Option<SummaryAgent>,
    allow_cloud: Option<bool>,
) -> Result<TranscriptionRecord, String> {
    let epoch = app.state::<crate::lock::Lock>().begin_unlocked()?;
    let agent = agent.unwrap_or_default();
    let allow_cloud = allow_cloud.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<TranscriptionState>();
        let lock = app.state::<crate::lock::Lock>();
        lock.still_unlocked(epoch)?;
        let snapshot = st.read_finished(&id)?;
        lock.still_unlocked(epoch)?;
        let summary = summarize_record_with(&snapshot, agent, allow_cloud, |agent, prompt| {
            run_cli_readonly(&st.support, agent, prompt)
        })?;
        st.commit_summary(&snapshot, summary, || lock.still_unlocked(epoch))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn transcription_ask(
    app: AppHandle,
    id: String,
    question: String,
    agent: Option<SummaryAgent>,
    allow_cloud: Option<bool>,
) -> Result<TranscriptionAnswer, String> {
    let epoch = app.state::<crate::lock::Lock>().begin_unlocked()?;
    let agent = agent.unwrap_or_default();
    let allow_cloud = allow_cloud.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<TranscriptionState>();
        let lock = app.state::<crate::lock::Lock>();
        lock.still_unlocked(epoch)?;
        let rec = st.read_finished(&id)?;
        lock.still_unlocked(epoch)?;
        let answer = answer_question_with(&rec, &question, agent, allow_cloud, |agent, prompt| {
            run_cli_readonly(&st.support, agent, prompt)
        })?;
        st.read_finished(&id)?;
        lock.still_unlocked(epoch)?;
        Ok(answer)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn transcription_save_to_project(
    app: AppHandle,
    st: State<TranscriptionState>,
    id: String,
    project_path: String,
) -> Result<TranscriptionRecord, String> {
    unlocked(&app)?;
    let dir = Path::new(project_path.trim());
    if !dir.is_dir() {
        return Err("Wybrany katalog projektu nie istnieje.".into());
    }
    st.edit_finished(&id, |record| {
        unlocked(&app)?;
        record.project_path = Some(dir.display().to_string());
        record.saved = true;
        Ok(())
    })
    .map(|(record, ())| record)
}

#[tauri::command]
pub fn transcription_append_note(
    app: AppHandle,
    st: State<TranscriptionState>,
    id: String,
    task_id: String,
    project_path: String,
) -> Result<String, String> {
    unlocked(&app)?;
    st.edit_finished(&id, |record| {
        unlocked(&app)?;
        let task = record
            .summary
            .as_mut()
            .and_then(|s| s.tasks.iter_mut().find(|t| t.id == task_id))
            .ok_or("Nie znaleziono zadania.")?;
        let note_path = append_project_note(&project_path, &record.title, task)?;
        task.status = TranscriptionTaskStatus::Notes;
        Ok(note_path)
    })
    .map(|(_, path)| path)
}

#[tauri::command]
pub fn transcription_create_plan_task(
    app: AppHandle,
    st: State<TranscriptionState>,
    id: String,
    task_id: String,
    project_path: String,
) -> Result<crate::mcp::PlanItem, String> {
    unlocked(&app)?;
    st.edit_finished(&id, |record| {
        unlocked(&app)?;
        let task = record
            .summary
            .as_mut()
            .and_then(|s| s.tasks.iter_mut().find(|t| t.id == task_id))
            .ok_or("Nie znaleziono zadania.")?;
        let mut notes = vec![format!("Z transkrypcji: {}", record.title)];
        if !task.owner.trim().is_empty() {
            notes.push(format!("Odpowiedzialny: {}", task.owner.trim()));
        }
        if !task.due.trim().is_empty() {
            notes.push(format!("Termin: {}", task.due.trim()));
        }
        let mcp = app.state::<crate::mcp::AppMcp>();
        let item = mcp.0.add_plan_item_desktop(
            &project_path,
            &task.title,
            &notes.join("\n"),
            "transcription",
        )?;
        task.status = TranscriptionTaskStatus::Task;
        Ok(item)
    })
    .map(|(_, item)| item)
}

#[tauri::command]
pub async fn transcription_send_phone(app: AppHandle, id: String) -> Result<(), String> {
    unlocked(&app)?;
    let rec = app.state::<TranscriptionState>().read_finished(&id)?;
    let summary = if let Some(s) = &rec.summary {
        let mut body = s.overview.clone();
        if !s.tasks.is_empty() {
            body.push_str("\nZadania:\n");
            for t in s.tasks.iter().take(8) {
                body.push_str(&format!("- {}\n", t.title));
            }
        }
        clip_chars(&body, 3800)
    } else {
        clip_chars(
            &rec.segments
                .iter()
                .map(|seg| seg.text.as_str())
                .collect::<Vec<_>>()
                .join(" "),
            3800,
        )
    };
    unlocked(&app)?;
    let remote = app.state::<crate::remote::RemoteState>();
    if remote.devices().is_empty() {
        return Err("Najpierw sparuj telefon w ustawieniach Zdalnie.".into());
    }
    remote
        .push_bot_reply(crate::remote::BotReply {
            id: format!("tr-{}", rec.id),
            name: rec.title,
            failed: false,
            summary,
            ts: crate::remote::now(),
        })
        .await
}

#[tauri::command]
pub fn transcription_delete(
    app: AppHandle,
    st: State<TranscriptionState>,
    id: String,
) -> Result<(), String> {
    unlocked(&app)?;
    st.delete_finished(&id)
}

// ── Testable chunked pipeline runner (fake audio + fake recognizer) ─────────

#[cfg(test)]
fn run_pipeline_with_recognizer<R: super::stt::Recognizer>(
    support: &Path,
    title: &str,
    source: AudioSource,
    diarize: bool,
    save_audio: bool,
    chunks: &[(AudioChannel, Vec<f32>)],
    recognizer: &mut R,
) -> Result<TranscriptionRecord, String> {
    let now = now_ms();
    let id = make_id(now);
    let md_path = record_md_path(support, &id);
    let wav_path = save_audio.then(|| record_wav_path(support, &id));
    let mut wav = match &wav_path {
        Some(p) => Some(WavWriter::create(p, RATE)?),
        None => None,
    };
    let mut diarizer = Diarizer::new(diarize, source == AudioSource::MicAndSystem);
    let mut rec = TranscriptionRecord {
        id: id.clone(),
        title: title.to_string(),
        created_ms: now,
        duration_ms: 0,
        source,
        project_path: None,
        markdown_path: md_path.display().to_string(),
        audio_path: wav_path.as_ref().map(|p| p.display().to_string()),
        speakers: BTreeMap::new(),
        segments: Vec::new(),
        summary: None,
        saved: false,
    };
    let mut cursor_ms = 0u64;
    let mut mic_vad = Vad::new(RATE);
    let mut sys_vad = Vad::new(RATE);

    let mut process = |channel: AudioChannel, audio: Vec<f32>, start_ms: u64, end_ms: u64| {
        let emb = extract_embedding(&audio, RATE);
        let raw = recognizer.transcribe(RATE, &audio);
        let text = raw.trim();
        if super::stt::silence(text) {
            return;
        }
        let speaker_id = diarizer.assign(channel, emb);
        rec.speakers = diarizer.speakers().clone();
        rec.segments.push(TranscriptionSegment {
            id: rec.segments.len() as u64 + 1,
            start_ms,
            end_ms: end_ms.max(start_ms),
            speaker_id,
            channel: channel.as_str().into(),
            text: text.to_string(),
        });
    };

    for (channel, samples) in chunks {
        let dur_ms = samples.len() as u64 * 1000 / RATE as u64;
        if let Some(w) = wav.as_mut()
            && *channel == AudioChannel::Mic
        {
            w.push_f32(samples)?;
        }
        let vad = match channel {
            AudioChannel::Mic => &mut mic_vad,
            AudioChannel::System => &mut sys_vad,
        };
        let mut emitted = false;
        for chunk in samples.chunks_exact(N) {
            let mut block = [0.0f32; N];
            block.copy_from_slice(chunk);
            if let (_, Some(speech)) = vad.push(block) {
                process(*channel, speech, cursor_ms, cursor_ms + dur_ms);
                emitted = true;
            }
        }
        if !emitted && let Some(speech) = vad.finish() {
            process(*channel, speech, cursor_ms, cursor_ms + dur_ms);
        }
        cursor_ms += dur_ms;
    }

    if let Some(w) = wav {
        w.finish(RATE)?;
    }
    rec.duration_ms = cursor_ms;
    rec.summary = Some(extractive_summary(&rec));
    save_record(support, &rec)?;
    Ok(rec)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    struct FakeRecognizer(VecDeque<String>);
    impl super::super::stt::Recognizer for FakeRecognizer {
        fn transcribe(&mut self, _sample_rate: u32, _samples: &[f32]) -> String {
            self.0.pop_front().unwrap_or_default()
        }
    }

    fn fake_tone(secs: f32, f0: f32, harmonics: &[(f32, f32)]) -> Vec<f32> {
        let len = (RATE as f32 * secs) as usize;
        (0..len)
            .map(|i| {
                let t = i as f32 / RATE as f32;
                let mut s = 0.0f32;
                for &(mult, amp) in harmonics {
                    s += amp * (2.0 * std::f32::consts::PI * f0 * mult * t).sin();
                }
                (s * 0.28).clamp(-1.0, 1.0)
            })
            .collect()
    }

    #[test]
    fn voice_commands_match_desk_and_hej_desk_variants() {
        assert_eq!(
            parse_raw_utterance("Desk, transkrypcja"),
            Some(VoiceCommand::Start)
        );
        assert_eq!(
            parse_raw_utterance("hej desk, transkrypcja"),
            Some(VoiceCommand::Start)
        );
        assert_eq!(
            parse_raw_utterance("Hej desk zacznij transkrypcję"),
            Some(VoiceCommand::Start)
        );
        assert_eq!(
            parse_raw_utterance("desk, koniec transkrypcji"),
            Some(VoiceCommand::Stop)
        );
        assert_eq!(
            parse_raw_utterance("Hej desk, zakończ transkrypcję!"),
            Some(VoiceCommand::Stop)
        );
        assert_eq!(
            parse_raw_utterance("desk, pauza transkrypcji"),
            Some(VoiceCommand::Pause)
        );
        assert_eq!(
            parse_raw_utterance("desk, wznów transkrypcję"),
            Some(VoiceCommand::Resume)
        );
        assert_eq!(parse_raw_utterance("transkrypcja"), None);
        assert_eq!(parse_raw_utterance("hej desk, otwórz safari"), None);
    }

    #[test]
    fn end_to_end_fake_audio_pipeline_diarizes_writes_markdown_searches_and_summarizes() {
        let tmp = tempfile::tempdir().unwrap();
        let proj = tmp.path().join("proj");
        fs::create_dir_all(&proj).unwrap();

        let me_voice = fake_tone(1.2, 120.0, &[(1.0, 1.0), (2.0, 0.7)]);
        let peer_a = fake_tone(1.2, 260.0, &[(1.0, 0.6), (6.0, 0.9), (10.0, 0.5)]);
        let peer_b = fake_tone(1.2, 145.0, &[(1.0, 0.9), (3.0, 0.8), (8.0, 0.4)]);

        let mut recg = FakeRecognizer(VecDeque::from([
            "Ustaliliśmy nową architekturę API.".to_string(),
            "Czy mamy gotowe testy wydajnościowe?".to_string(),
            "Trzeba przygotować migrację bazy do piątku.".to_string(),
        ]));

        let rec = run_pipeline_with_recognizer(
            tmp.path(),
            "Spotkanie sprintowe",
            AudioSource::MicAndSystem,
            true,
            false,
            &[
                (AudioChannel::Mic, me_voice),
                (AudioChannel::System, peer_a),
                (AudioChannel::System, peer_b),
            ],
            &mut recg,
        )
        .unwrap();

        assert_eq!(rec.segments.len(), 3);
        assert!(rec.audio_path.is_none(), "audio is not saved by default");
        assert!(!record_wav_path(tmp.path(), &rec.id).exists());
        assert_eq!(rec.segments[0].speaker_id, "me");
        assert_eq!(rec.segments[1].speaker_id, "speaker_1");
        assert_eq!(rec.segments[2].speaker_id, "speaker_2");

        let md = fs::read_to_string(&rec.markdown_path).unwrap();
        assert!(md.contains("title: \"Spotkanie sprintowe\""));
        assert!(md.contains("[00:00]"));
        assert!(md.contains("**Ja:** Ustaliliśmy nową architekturę API."));
        assert!(md.contains("## Podsumowanie"));
        assert!(md.contains("### Decyzje"));
        assert!(md.contains("### Zadania"));
        assert!(md.contains("### Otwarte pytania"));

        let sum = rec.summary.as_ref().unwrap();
        assert_eq!(sum.model_used, "local-extractive (offline)");
        assert_eq!(sum.decisions.len(), 1);
        assert_eq!(sum.open_questions.len(), 1);
        assert_eq!(sum.tasks.len(), 1);
        assert_eq!(sum.tasks[0].due, "piątek");

        // Diacritic-insensitive search across saved transcripts.
        assert_eq!(list_records(tmp.path(), Some("migracje")).len(), 1);
        assert_eq!(list_records(tmp.path(), Some("sprintowe")).len(), 1);
        assert_eq!(list_records(tmp.path(), Some("nieistniejace")).len(), 0);

        // Append task note to project.
        let note_path =
            append_project_note(&proj.display().to_string(), &rec.title, &sum.tasks[0]).unwrap();
        let note_md = fs::read_to_string(note_path).unwrap();
        assert!(note_md.contains("migrację bazy"));
        assert!(note_md.contains("do: piątek"));

        // Delete removes markdown and metadata.
        delete_record(tmp.path(), &rec.id).unwrap();
        assert!(list_records(tmp.path(), None).is_empty());
        assert!(!Path::new(&rec.markdown_path).exists());
    }

    #[test]
    fn opt_in_wav_writer_produces_valid_riff_header_and_retention_prunes_old() {
        let tmp = tempfile::tempdir().unwrap();
        let tone = fake_tone(1.0, 220.0, &[(1.0, 1.0)]);
        let mut recg = FakeRecognizer(VecDeque::from(["Test nagrania WAV.".into()]));
        let rec = run_pipeline_with_recognizer(
            tmp.path(),
            "Próba WAV",
            AudioSource::Mic,
            false,
            true,
            &[(AudioChannel::Mic, tone)],
            &mut recg,
        )
        .unwrap();
        let wav_path = PathBuf::from(rec.audio_path.as_ref().unwrap());
        let bytes = fs::read(&wav_path).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        assert!(bytes.len() > 44);

        // Backdate created_ms by 10 days and prune with 7-day retention.
        let mut old = load_record(tmp.path(), &rec.id).unwrap();
        old.created_ms = now_ms().saturating_sub(10 * DAY_MS);
        save_record(tmp.path(), &old).unwrap();
        assert_eq!(prune_expired(tmp.path(), Some(7), now_ms()), 1);
        assert!(!wav_path.exists());
        assert!(list_records(tmp.path(), None).is_empty());
    }

    #[test]
    fn locked_archive_commands_return_no_private_content() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tauri::test::mock_builder()
            .manage(crate::lock::Lock::default())
            .manage(TranscriptionState::new(tmp.path()))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.state::<crate::lock::Lock>().set_locked_for_test(true);
        assert!(transcription_status(app.state(), app.state()).is_err());
        assert!(transcription_settings(app.state(), app.state()).is_err());
        assert!(transcription_list(app.state(), app.state(), None).is_err());
        assert!(transcription_get(app.state(), app.state(), "tr-private".into()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn project_note_rejects_a_repository_symlink_destination() {
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(other.path(), root.path().join(".desk")).unwrap();
        assert!(project_export_dir(root.path()).is_err());
        assert!(!other.path().join("notes.md").exists());
    }

    #[test]
    fn cloud_summary_and_ask_refuse_without_consent_and_validate_ids() {
        let tmp = tempfile::tempdir().unwrap();
        let rec = TranscriptionRecord {
            id: "tr-test-1".into(),
            title: "Plan".into(),
            created_ms: now_ms(),
            duration_ms: 1000,
            source: AudioSource::Mic,
            project_path: None,
            markdown_path: record_md_path(tmp.path(), "tr-test-1")
                .display()
                .to_string(),
            audio_path: None,
            speakers: BTreeMap::from([("me".into(), "Ja".into())]),
            segments: vec![TranscriptionSegment {
                id: 1,
                start_ms: 0,
                end_ms: 1000,
                speaker_id: "me".into(),
                channel: "mic".into(),
                text: "Ustaliliśmy premierę na piątek.".into(),
            }],
            summary: None,
            saved: false,
        };
        save_record(tmp.path(), &rec).unwrap();
        let mut wrong = rec.clone();
        wrong.id = "tr-other-id".into();
        fs::write(
            record_json_path(tmp.path(), &rec.id),
            serde_json::to_vec(&wrong).unwrap(),
        )
        .unwrap();
        assert!(load_record(tmp.path(), &rec.id).is_err());
        save_record(tmp.path(), &rec).unwrap();
        #[cfg(unix)]
        {
            let alias = record_json_path(tmp.path(), "tr-symlink");
            std::os::unix::fs::symlink(record_json_path(tmp.path(), &rec.id), &alias).unwrap();
            assert!(load_record(tmp.path(), "tr-symlink").is_err());
        }
        let unexpected_cloud_call = |_, _| panic!("should not run a cloud agent");
        for agent in [SummaryAgent::Claude, SummaryAgent::Codex, SummaryAgent::Antigravity] {
            assert!(summarize_record_with(&rec, agent, false, unexpected_cloud_call).is_err());
            assert!(answer_question_with(&rec, "Kiedy premiera?", agent, false, unexpected_cloud_call).is_err());
        }

        let ans = answer_question_with(
            &rec, "Kiedy premiera?", SummaryAgent::Local, false, unexpected_cloud_call,
        ).unwrap();
        assert!(ans.answer.contains("[00:00]"));
        assert_eq!(ans.citations, vec!["00:00"]);
        assert!(ans.model_used.contains("offline"));
        // Punctuation must not create a mismatch or a substring match.
        assert!(extractive_answer(&rec, "premierowy?").citations.is_empty());
        assert!(extractive_answer(&rec, "Kiedy?").citations.is_empty());

        assert_eq!(
            summarize_record_with(&rec, SummaryAgent::Local, false, unexpected_cloud_call)
                .unwrap()
                .model_used,
            "local-extractive (offline)"
        );

        for bad in ["", "../escape", "a/b", "a\\b", "x.json"] {
            assert!(!is_valid_id(bad), "{bad}");
            assert!(load_record(tmp.path(), bad).is_err());
        }
    }

    fn archive_fixture(support: &Path) -> TranscriptionRecord {
        let mut fake = FakeRecognizer(VecDeque::from(["Ustaliliśmy termin na piątek.".into()]));
        run_pipeline_with_recognizer(
            support,
            "Spotkanie testowe",
            AudioSource::Mic,
            false,
            true,
            &[(AudioChannel::Mic, fake_tone(1.0, 220.0, &[(1.0, 1.0)]))],
            &mut fake,
        )
        .unwrap()
    }

    #[test]
    fn selected_cloud_agent_generates_summary_and_answer_after_consent() {
        let temp = tempfile::tempdir().unwrap();
        let record = archive_fixture(temp.path());
        let state = TranscriptionState::new(temp.path());
        for (id, provider) in [
            ("claude", SummaryAgent::Claude),
            ("codex", SummaryAgent::Codex),
            ("antigravity", SummaryAgent::Antigravity),
        ] {
            let agent = serde_json::from_value(serde_json::json!(id)).unwrap();
            let snapshot = state.read_finished(&record.id).unwrap();
            let summary = summarize_record_with(&snapshot, agent, true, |selected, prompt| {
                assert_eq!(selected, provider);
                assert!(prompt.contains("Ustaliliśmy termin na piątek."));
                Ok(r#"{"overview":"Termin ustalono.","tasks":[{"title":"Zamknąć plan"}]}"#.into())
            })
            .unwrap();
            state.commit_summary(&snapshot, summary, || Ok(())).unwrap();
            let saved = load_record(temp.path(), &record.id).unwrap().summary.unwrap();
            assert_eq!(saved.model_used, id);
            assert_eq!(saved.tasks[0].title, "Zamknąć plan");

            let answer = answer_question_with(&snapshot, "Kiedy?", agent, true, |selected, prompt| {
                assert_eq!(selected, provider);
                assert!(prompt.contains("Kiedy?"));
                assert!(prompt.contains("Ustaliliśmy termin na piątek."));
                Ok("[00:00] W piątek.".into())
            })
            .unwrap();
            assert_eq!(answer.model_used, id);
            assert_eq!(answer.answer, "[00:00] W piątek.");
        }
    }

    #[test]
    fn late_summary_cannot_resurrect_deleted_archive_or_overwrite_an_edit() {
        let tmp = tempfile::tempdir().unwrap();
        let st = TranscriptionState::new(tmp.path());
        let snapshot = archive_fixture(tmp.path());
        let summary = extractive_summary(&snapshot);
        let committed = st
            .commit_summary(&snapshot, summary.clone(), || {
                // The final authorization check, comparison, and save share the
                // same guard as deletion, edits, and retention.
                assert!(matches!(
                    st.inner.try_lock(),
                    Err(std::sync::TryLockError::WouldBlock)
                ));
                Ok(())
            })
            .unwrap();
        st.edit_finished(&snapshot.id, |current| {
            current.title = "Zmieniony tytuł".into();
            Ok(())
        })
        .unwrap();
        assert!(
            st.commit_summary(&committed, summary.clone(), || Ok(()))
                .is_err()
        );
        assert_eq!(
            st.read_finished(&snapshot.id).unwrap().title,
            "Zmieniony tytuł"
        );
        let before_delete = st.read_finished(&snapshot.id).unwrap();
        st.delete_finished(&snapshot.id).unwrap();
        assert!(
            st.commit_summary(&before_delete, summary, || Ok(()))
                .is_err()
        );
        assert!(!record_json_path(tmp.path(), &snapshot.id).exists());
        assert!(!record_md_path(tmp.path(), &snapshot.id).exists());
        assert!(!record_wav_path(tmp.path(), &snapshot.id).exists());
    }

    #[test]
    fn lock_epoch_refuses_an_async_summary_after_unlocking_again() {
        let tmp = tempfile::tempdir().unwrap();
        let st = TranscriptionState::new(tmp.path());
        let record = archive_fixture(tmp.path());
        let mut changed_summary = extractive_summary(&record);
        changed_summary.overview = "Nie zapisuj tego tekstu".into();
        let lock = crate::lock::Lock::default();
        let epoch = lock.begin_unlocked().unwrap();
        lock.set_locked_for_test(true);
        lock.set_locked_for_test(false);
        assert!(
            st.commit_summary(&record, changed_summary, || lock.still_unlocked(epoch))
                .is_err()
        );
        assert_eq!(st.read_finished(&record.id).unwrap(), record);
    }

    #[test]
    fn retention_cannot_be_undone_by_an_in_flight_summary() {
        let tmp = tempfile::tempdir().unwrap();
        let st = TranscriptionState::new(tmp.path());
        let record = archive_fixture(tmp.path());
        let (old, ()) = st
            .edit_finished(&record.id, |rec| {
                rec.created_ms = now_ms().saturating_sub(2 * DAY_MS);
                Ok(())
            })
            .unwrap();
        save_settings(
            tmp.path(),
            &TranscriptionSettings {
                retention_days: Some(1),
                ..TranscriptionSettings::default()
            },
        )
        .unwrap();
        st.prune_if_idle(&mut st.inner.lock().unwrap());
        assert!(
            st.commit_summary(&old, extractive_summary(&old), || Ok(()))
                .is_err()
        );
        assert!(list_records(tmp.path(), None).is_empty());
    }

    #[test]
    fn parses_agent_json_and_formats_timestamps() {
        assert_eq!(format_timestamp(0), "00:00");
        assert_eq!(format_timestamp(65_000), "01:05");
        assert_eq!(format_timestamp(3_661_000), "1:01:01");

        let raw = "```json\n{\"overview\":\"Krótki opis\",\"decisions\":[\"D1\"],\"tasks\":[{\"owner\":\"Anna\",\"title\":\"Zrób testy\",\"due\":\"jutro\"}],\"openQuestions\":[\"Czy API gotowe?\"]}\n```";
        let sum = parse_summary_json(raw, "claude");
        assert_eq!(sum.overview, "Krótki opis");
        assert_eq!(sum.decisions, vec!["D1"]);
        assert_eq!(sum.tasks[0].owner, "Anna");
        assert_eq!(sum.tasks[0].due, "jutro");
        assert_eq!(sum.open_questions, vec!["Czy API gotowe?"]);
    }
}
