//! "Nagraj ekran i opowiedz" runtime orchestrator (Etap 1):
//! Reuses local TinyASR (`MicOwner::Narration`), Replay's 7-guard step recorder (`screen::replay`),
//! and existing cross-platform screen capture while handling Linux Wayland honestly
//! (voice + screenshots without global clicks).

pub(crate) mod core;
pub(crate) mod store;

use self::core::{
    CandidateFrame, FrameFingerprint, FrameTrigger, MAX_CANDIDATE_FRAMES, MIN_CHANGE_GAP_MS,
    NarrationStep, TTL_MS, clamp_max_frames, fingerprint_rgba, grid_change_ratio,
    is_significant_change, select_frames, summarize_recorded_step,
};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const SAMPLE_POLL: Duration = Duration::from_millis(500);
const CLICK_SETTLE_DELAY: Duration = Duration::from_millis(150);
const PRUNE_INTERVAL: Duration = Duration::from_secs(60 * 60);
const MAX_FRAME_EDGE: u32 = 1568;
const PREVIEW_EDGE: u32 = 420;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn narrations_root() -> PathBuf {
    crate::env::support_dir().join("narrations")
}

/// Runs startup 7-day TTL cleanup and schedules hourly background pruning.
pub(crate) fn setup(support: &Path) {
    let root = support.join("narrations");
    let _ = store::prune_expired(&root, now_ms(), TTL_MS);
    let _ = std::thread::Builder::new()
        .name("narration-prune".into())
        .spawn(move || loop {
            std::thread::sleep(PRUNE_INTERVAL);
            let _ = store::prune_expired(&root, now_ms(), TTL_MS);
        });
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSource {
    pub id: String,
    /// "window" | "display"
    pub kind: &'static str,
    pub name: String,
    pub detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_index: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MicSource {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NarrationSources {
    pub sources: Vec<CaptureSource>,
    pub microphones: Vec<MicSource>,
    pub permissions: super::Permissions,
    pub wayland_mode: bool,
    pub can_capture_screen: bool,
    pub can_capture_clicks: bool,
    pub mic_denied: bool,
    pub stt_ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stt_error: Option<String>,
    pub default_max_frames: usize,
    pub min_max_frames: usize,
    pub hard_max_frames: usize,
    pub retention_days: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NarrationLiveStatus {
    pub active: bool,
    pub session_id: String,
    pub source_label: String,
    pub elapsed_ms: u64,
    pub frame_count: usize,
    pub captured_count: usize,
    pub max_frames: usize,
    pub click_count: usize,
    pub clicks_enabled: bool,
    pub wayland_mode: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped_reason: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NarrationFrameOut {
    pub id: String,
    pub path: String,
    pub timestamp_ms: u64,
    pub trigger: FrameTrigger,
    pub action_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub click_x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub click_y: Option<f64>,
    pub preview_data_url: String,
    pub image_base64: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NarrationDraft {
    pub session_id: String,
    pub source_label: String,
    pub duration_ms: u64,
    pub clicks_enabled: bool,
    pub wayland_mode: bool,
    pub max_frames: usize,
    pub total_captured: usize,
    pub dropped_count: usize,
    pub overflowed: bool,
    pub frames: Vec<NarrationFrameOut>,
    pub steps: Vec<NarrationStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped_reason: Option<String>,
}

struct ActiveNarration {
    session_id: String,
    source_label: String,
    started: Instant,
    max_frames: usize,
    clicks_enabled: bool,
    wayland_mode: bool,
    stop: Arc<AtomicBool>,
    cancel: Arc<AtomicBool>,
    candidates: Arc<Mutex<Vec<CandidateFrame>>>,
    steps: Arc<Mutex<Vec<NarrationStep>>>,
    worker: Option<std::thread::JoinHandle<()>>,
}

static ACTIVE: Mutex<Option<ActiveNarration>> = Mutex::new(None);

pub(crate) fn is_active() -> bool {
    ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).is_some()
}

fn emit_live(app: &AppHandle, status: &NarrationLiveStatus) {
    crate::freefall::emit_ui(app, "narration://state", status.clone());
}

/// Immediately stops and wipes any active narration when Desk locks.
pub(crate) fn stop_on_lock(app: &AppHandle) {
    let active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).take();
    let Some(mut active) = active else { return };
    active.cancel.store(true, Ordering::SeqCst);
    active.stop.store(true, Ordering::SeqCst);
    #[cfg(feature = "voice")]
    crate::voice::stop_narration(app, true);
    if active.clicks_enabled {
        let _ = super::replay::stop_recording_sync(app, true);
    }
    if let Some(handle) = active.worker.take() {
        let _ = handle.join();
    }
    store::wipe_session_dir(&narrations_root(), &active.session_id);
    emit_live(
        app,
        &NarrationLiveStatus {
            active: false,
            session_id: active.session_id,
            source_label: active.source_label,
            elapsed_ms: active.started.elapsed().as_millis() as u64,
            frame_count: 0,
            captured_count: 0,
            max_frames: active.max_frames,
            click_count: 0,
            clicks_enabled: active.clicks_enabled,
            wayland_mode: active.wayland_mode,
            notice: None,
            stopped_reason: Some("locked".into()),
        },
    );
}

/// Stops active narration on `Esc Esc` (preserving captured frames for preview or letting UI open preview).
pub(crate) fn stop_on_escape(app: &AppHandle) {
    let guard = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
    let Some(active) = guard.as_ref() else { return };
    active.stop.store(true, Ordering::SeqCst);
    emit_live(
        app,
        &NarrationLiveStatus {
            active: false,
            session_id: active.session_id.clone(),
            source_label: active.source_label.clone(),
            elapsed_ms: active.started.elapsed().as_millis() as u64,
            frame_count: active
                .candidates
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .len()
                .min(active.max_frames),
            captured_count: active.candidates.lock().unwrap_or_else(|e| e.into_inner()).len(),
            max_frames: active.max_frames,
            click_count: active.steps.lock().unwrap_or_else(|e| e.into_inner()).len(),
            clicks_enabled: active.clicks_enabled,
            wayland_mode: active.wayland_mode,
            notice: Some(tr!("Nagrywanie zatrzymane przez Esc Esc.", "Recording stopped via Esc Esc.").into()),
            stopped_reason: Some("escape".into()),
        },
    );
}

fn is_wayland_session() -> bool {
    #[cfg(target_os = "linux")]
    {
        super::linux::on_wayland()
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

fn enumerate_sources() -> Vec<CaptureSource> {
    let mut out = Vec::new();
    #[cfg(target_os = "macos")]
    {
        let own_pid = std::process::id() as i32;
        if let Ok(windows) = super::desktop::windows() {
            let mut seen = 0usize;
            for w in windows {
                if seen >= 8 {
                    break;
                }
                if w.layer != 0 || w.pid == own_pid || w.bounds.w < 160.0 || w.bounds.h < 120.0 {
                    continue;
                }
                let app_name = super::desktop::app_name(w.pid).unwrap_or_default();
                if super::replay::sensitive::is_forbidden_app(&app_name, &app_name) {
                    continue;
                }
                let title = w.title.trim();
                let label = if title.is_empty() {
                    app_name.clone()
                } else {
                    format!("{app_name} — {title}")
                };
                if label.trim().is_empty() {
                    continue;
                }
                out.push(CaptureSource {
                    id: format!("win:{}", w.number),
                    kind: "window",
                    name: label,
                    detail: format!("{}×{}", w.bounds.w.round() as i32, w.bounds.h.round() as i32),
                    window_id: Some(w.number),
                    display_index: None,
                });
                seen += 1;
            }
        }
        for (idx, disp) in super::desktop::displays().iter().enumerate() {
            out.push(CaptureSource {
                id: format!("display:{idx}"),
                kind: "display",
                name: if idx == 0 {
                    tr!("Cały ekran — Monitor główny", "Whole screen — Primary display").into()
                } else {
                    format!("{} {}", tr!("Cały ekran — Monitor", "Whole screen — Display"), idx + 1)
                },
                detail: format!("{}×{}", disp.bounds.w.round() as i32, disp.bounds.h.round() as i32),
                window_id: None,
                display_index: Some(idx),
            });
        }
    }
    #[cfg(target_os = "windows")]
    {
        for (idx, rect) in super::win::displays().iter().enumerate() {
            out.push(CaptureSource {
                id: format!("display:{idx}"),
                kind: "display",
                name: if idx == 0 {
                    tr!("Cały ekran — Monitor główny", "Whole screen — Primary display").into()
                } else {
                    format!("{} {}", tr!("Cały ekran — Monitor", "Whole screen — Display"), idx + 1)
                },
                detail: format!("{}×{}", rect.w.round() as i32, rect.h.round() as i32),
                window_id: None,
                display_index: Some(idx),
            });
        }
    }
    #[cfg(target_os = "linux")]
    {
        out.push(CaptureSource {
            id: "display:0".into(),
            kind: "display",
            name: tr!("Cały ekran", "Whole screen").into(),
            detail: if super::linux::on_wayland() {
                "Wayland".into()
            } else {
                "X11".into()
            },
            window_id: None,
            display_index: Some(0),
        });
    }
    if out.is_empty() {
        out.push(CaptureSource {
            id: "display:0".into(),
            kind: "display",
            name: tr!("Cały ekran", "Whole screen").into(),
            detail: String::new(),
            window_id: None,
            display_index: Some(0),
        });
    }
    out
}

/// Captures one JPEG frame (<= 1568 px long edge) + its visual fingerprint without writing any password managers.
/// Returns `Ok(None)` when a password manager is visible so the frame is silently skipped.
fn capture_one_frame(
    app: &AppHandle,
    source_id: &str,
    epoch: u64,
) -> Result<Option<(Vec<u8>, FrameFingerprint)>, String> {
    app.state::<crate::lock::Lock>().still_unlocked(epoch)?;

    #[cfg(target_os = "macos")]
    {
        if !objc2_core_graphics::CGPreflightScreenCaptureAccess() {
            return Err(
                tr!(
                    "Włącz Nagrywanie ekranu dla Desk w ustawieniach prywatności macOS.",
                    "Enable Screen Recording for Desk in macOS Privacy & Security."
                )
                .into(),
            );
        }
        let secret_before = super::desktop::secret_windows()?;
        let own = crate::freefall::own_windows();
        let hidden = [own, secret_before.clone()].concat();
        let displays = super::desktop::displays();
        let (display, area) = if let Some(win_str) = source_id.strip_prefix("win:")
            && let Ok(win_num) = win_str.parse::<i64>()
            && let Ok(windows) = super::desktop::windows()
            && let Some(win) = windows.into_iter().find(|w| w.number == win_num && w.bounds.w > 16.0 && w.bounds.h > 16.0)
        {
            let cx = win.bounds.x + win.bounds.w / 2.0;
            let cy = win.bounds.y + win.bounds.h / 2.0;
            let disp = displays
                .iter()
                .find(|d| {
                    cx >= d.bounds.x
                        && cx < d.bounds.x + d.bounds.w
                        && cy >= d.bounds.y
                        && cy < d.bounds.y + d.bounds.h
                })
                .or_else(|| displays.first())
                .ok_or_else(|| "Brak aktywnego ekranu.".to_string())?;
            let x1 = win.bounds.x.max(disp.bounds.x);
            let y1 = win.bounds.y.max(disp.bounds.y);
            let x2 = (win.bounds.x + win.bounds.w).min(disp.bounds.x + disp.bounds.w);
            let y2 = (win.bounds.y + win.bounds.h).min(disp.bounds.y + disp.bounds.h);
            let cropped = super::frame::Rect {
                x: x1,
                y: y1,
                w: (x2 - x1).max(1.0),
                h: (y2 - y1).max(1.0),
            };
            (disp, cropped)
        } else {
            let idx = source_id
                .strip_prefix("display:")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            let disp = displays
                .get(idx)
                .or_else(|| displays.first())
                .ok_or_else(|| "Brak aktywnego ekranu.".to_string())?;
            (disp, disp.bounds)
        };
        let size = super::frame::picture_size(area, display.pixels_per_point, f64::from(MAX_FRAME_EDGE));
        let Some(jpeg) = super::picture::take_jpeg_without(display, area, size, &hidden) else {
            return Ok(None);
        };
        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        if super::desktop::secret_windows()?.iter().any(|id| !secret_before.contains(id)) {
            return Ok(None);
        }
        let dyn_img = image::load_from_memory(&jpeg).map_err(|e| e.to_string())?;
        let rgba = dyn_img.to_rgba8();
        let fp = fingerprint_rgba(rgba.as_raw(), rgba.width(), rgba.height());
        return Ok(Some((jpeg, fp)));
    }

    #[cfg(target_os = "windows")]
    {
        let _ = source_id;
        match super::win::capture_screen(app, false, epoch) {
            Ok(cap) => {
                let raw = B64.decode(&cap.png_base64).map_err(|e| e.to_string())?;
                let dyn_img = image::load_from_memory(&raw).map_err(|e| e.to_string())?;
                let rgba = dyn_img.to_rgba8();
                let fp = fingerprint_rgba(rgba.as_raw(), rgba.width(), rgba.height());
                let jpeg = encode_jpeg(&dyn_img, MAX_FRAME_EDGE, 80)?;
                Ok(Some((jpeg, fp)))
            }
            Err(e) if e.contains("menedżer haseł") || e.contains("password manager") => Ok(None),
            Err(e) => Err(e),
        }
    }

    #[cfg(target_os = "linux")]
    {
        let _ = source_id;
        if super::linux::on_wayland() {
            // Honest Wayland mode: X11 capture is unavailable; voice still records cleanly.
            return Ok(None);
        }
        let check = || app.state::<crate::lock::Lock>().still_unlocked(epoch);
        match super::linux::capture_screen(&crate::env::support_dir(), false, &check) {
            Ok(cap) => {
                let raw = B64.decode(&cap.png_base64).map_err(|e| e.to_string())?;
                let dyn_img = image::load_from_memory(&raw).map_err(|e| e.to_string())?;
                let rgba = dyn_img.to_rgba8();
                let fp = fingerprint_rgba(rgba.as_raw(), rgba.width(), rgba.height());
                let jpeg = encode_jpeg(&dyn_img, MAX_FRAME_EDGE, 80)?;
                Ok(Some((jpeg, fp)))
            }
            Err(e) if e.contains("menedżer haseł") || e.contains("password manager") => Ok(None),
            Err(e) => Err(e),
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, source_id, epoch);
        Ok(None)
    }
}

#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn encode_jpeg(img: &image::DynamicImage, max_edge: u32, quality: u8) -> Result<Vec<u8>, String> {
    let resized = if img.width() > max_edge || img.height() > max_edge {
        img.thumbnail(max_edge, max_edge)
    } else {
        img.clone()
    };
    let mut out = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality);
    enc.encode_image(&resized.to_rgb8()).map_err(|e| e.to_string())?;
    Ok(out)
}

fn make_preview_data_url(bytes: &[u8]) -> String {
    if let Ok(img) = image::load_from_memory(bytes) {
        let thumb = if img.width() > PREVIEW_EDGE || img.height() > PREVIEW_EDGE {
            img.thumbnail(PREVIEW_EDGE, PREVIEW_EDGE)
        } else {
            img
        };
        let mut buf = Vec::new();
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 75);
        if enc.encode_image(&thumb.to_rgb8()).is_ok() {
            return format!("data:image/jpeg;base64,{}", B64.encode(&buf));
        }
    }
    format!("data:image/jpeg;base64,{}", B64.encode(bytes))
}

#[tauri::command]
pub async fn narration_sources(app: AppHandle) -> Result<NarrationSources, String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    tauri::async_runtime::spawn_blocking(move || {
        let permissions = super::platform::backend().permissions();
        let wayland_mode = is_wayland_session();
        let sources = enumerate_sources();
        #[cfg(feature = "voice")]
        let (microphones, mic_denied, (stt_ready, stt_error)) = (
            crate::voice::list_input_devices()
                .into_iter()
                .map(|m| MicSource {
                    id: m.id,
                    name: m.name,
                    is_default: m.is_default,
                })
                .collect(),
            crate::voice::mic_is_denied(),
            crate::voice::stt_readiness(&app),
        );
        #[cfg(not(feature = "voice"))]
        let (microphones, mic_denied, (stt_ready, stt_error)) = {
            let _ = &app;
            (
                Vec::new(),
                false,
                (
                    false,
                    Some(tr!("Obsługa głosu jest wyłączona w tej kompilacji.", "Voice is disabled in this build.").into()),
                ),
            )
        };

        let can_capture_screen = permissions.screen_recording || cfg!(target_os = "windows");
        let can_capture_clicks = !wayland_mode
            && permissions.accessibility
            && (!cfg!(target_os = "macos") || permissions.input_monitoring);

        Ok(NarrationSources {
            sources,
            microphones,
            permissions,
            wayland_mode,
            can_capture_screen,
            can_capture_clicks,
            mic_denied,
            stt_ready,
            stt_error,
            default_max_frames: core::DEFAULT_MAX_FRAMES,
            min_max_frames: core::MIN_MAX_FRAMES,
            hard_max_frames: core::HARD_MAX_FRAMES,
            retention_days: 7,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn narration_start(
    app: AppHandle,
    source_id: String,
    source_label: Option<String>,
    mic_id: Option<String>,
    max_frames: Option<u8>,
) -> Result<NarrationLiveStatus, String> {
    let epoch = app.state::<crate::lock::Lock>().begin_unlocked()?;
    if is_active() {
        return Err(tr!("Nagrywanie ekranu już trwa.", "Screen narration is already running.").into());
    }
    let permissions = super::platform::backend().permissions();
    let wayland_mode = is_wayland_session();
    #[cfg(target_os = "macos")]
    if !permissions.screen_recording {
        return Err(
            tr!(
                "Włącz Nagrywanie ekranu dla Desk w ustawieniach prywatności macOS.",
                "Enable Screen Recording for Desk in macOS Privacy & Security."
            )
            .into(),
        );
    }

    let max_cap = clamp_max_frames(max_frames);
    let session_id = store::random_session_id();
    let root = narrations_root();
    let session_dir = store::create_session_dir(&root, &session_id, now_ms())?;
    let label = source_label
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| tr!("Cały ekran", "Whole screen").into());

    // 1. Start local TinyASR speech capture (MicOwner::Narration).
    #[cfg(feature = "voice")]
    if let Err(e) = crate::voice::start_narration(&app, mic_id) {
        store::wipe_session_dir(&root, &session_id);
        return Err(e);
    }
    #[cfg(not(feature = "voice"))]
    let _ = mic_id;

    // 2. Start 7-guard step recorder if platform & permissions support it; degrade honestly on Wayland or missing AX.
    let mut clicks_enabled = false;
    let mut notice: Option<String> = None;
    if wayland_mode {
        notice = Some(
            tr!(
                "Tryb Wayland: nagrywam głos i zdjęcia bez listy kliknięć.",
                "Wayland mode: recording voice and screenshots without click list."
            )
            .into(),
        );
    } else if permissions.accessibility && (!cfg!(target_os = "macos") || permissions.input_monitoring) {
        match super::replay::start_recording_sync(&app) {
            Ok(_) => clicks_enabled = true,
            Err(_) => {
                notice = Some(
                    tr!(
                        "Nagrywam głos i zdjęcia (lista kliknięć wymaga uprawnień Dostępności).",
                        "Recording voice and screenshots (click list needs Accessibility permission)."
                    )
                    .into(),
                );
            }
        }
    } else {
        notice = Some(
            tr!(
                "Nagrywam głos i zdjęcia (brak uprawnień do rejestrowania kliknięć).",
                "Recording voice and screenshots (click observation permission not granted)."
            )
            .into(),
        );
    }

    let started = Instant::now();
    let stop = Arc::new(AtomicBool::new(false));
    let cancel = Arc::new(AtomicBool::new(false));
    let candidates = Arc::new(Mutex::new(Vec::<CandidateFrame>::new()));
    let steps = Arc::new(Mutex::new(Vec::<NarrationStep>::new()));

    let initial = NarrationLiveStatus {
        active: true,
        session_id: session_id.clone(),
        source_label: label.clone(),
        elapsed_ms: 0,
        frame_count: 0,
        captured_count: 0,
        max_frames: max_cap,
        click_count: 0,
        clicks_enabled,
        wayland_mode,
        notice: notice.clone(),
        stopped_reason: None,
    };
    emit_live(&app, &initial);

    let worker_app = app.clone();
    let worker_session = session_id.clone();
    let worker_label = label.clone();
    let worker_stop = stop.clone();
    let worker_cancel = cancel.clone();
    let worker_candidates = candidates.clone();
    let worker_steps = steps.clone();
    let worker_notice = notice.clone();

    let worker = std::thread::Builder::new()
        .name("desk-narration-sampler".into())
        .spawn(move || {
            let mut last_fp: Option<FrameFingerprint> = None;
            let mut last_change_ms: u64 = 0;
            let mut seen_steps: usize = 0;
            let mut seq: usize = 0;

            let mut push_frame = |trigger: FrameTrigger, action_label: String, app_name: Option<String>, prev_fp: &mut Option<FrameFingerprint>| {
                if worker_cancel.load(Ordering::SeqCst) {
                    return;
                }
                let Ok(Some((jpeg, fp))) = capture_one_frame(&worker_app, &source_id, epoch) else {
                    return;
                };
                let elapsed = started.elapsed().as_millis() as u64;
                let score = prev_fp
                    .as_ref()
                    .map(|p| grid_change_ratio(&p.grid, &fp.grid))
                    .unwrap_or(1.0);
                if trigger == FrameTrigger::Change {
                    if let Some(prev) = prev_fp.as_ref()
                        && (!is_significant_change(prev, &fp) || elapsed.saturating_sub(last_change_ms) < MIN_CHANGE_GAP_MS)
                    {
                        return;
                    }
                    last_change_ms = elapsed;
                }
                let mut list = worker_candidates.lock().unwrap_or_else(|e| e.into_inner());
                if list.len() >= MAX_CANDIDATE_FRAMES {
                    return;
                }
                seq += 1;
                let fid = format!("f{seq}");
                if let Ok(path) = store::save_frame_file(&session_dir, &fid, "jpg", &jpeg) {
                    list.push(CandidateFrame {
                        id: fid,
                        path: path.display().to_string(),
                        timestamp_ms: elapsed,
                        trigger,
                        action_label,
                        app: app_name,
                        click_x: None,
                        click_y: None,
                        fingerprint: fp.clone(),
                        change_score: score,
                    });
                    *prev_fp = Some(fp);
                }
            };

            // Initial t=0 frame.
            push_frame(
                FrameTrigger::Start,
                tr!("Początek nagrania", "Start of recording").into(),
                None,
                &mut last_fp,
            );

            while !worker_stop.load(Ordering::SeqCst) {
                if worker_app.state::<crate::lock::Lock>().still_unlocked(epoch).is_err() {
                    worker_cancel.store(true, Ordering::SeqCst);
                    break;
                }
                std::thread::sleep(SAMPLE_POLL);
                if worker_stop.load(Ordering::SeqCst) {
                    break;
                }

                // Check new 7-guard steps from Replay recorder.
                if clicks_enabled {
                    let rec_status = super::replay::current_recording_status();
                    if rec_status.steps.len() > seen_steps {
                        let new_items = &rec_status.steps[seen_steps..];
                        seen_steps = rec_status.steps.len();
                        let elapsed = started.elapsed().as_millis() as u64;
                        let mut last_summary: Option<NarrationStep> = None;
                        {
                            let mut st = worker_steps.lock().unwrap_or_else(|e| e.into_inner());
                            for item in new_items {
                                if let Some(summary) = summarize_recorded_step(item, elapsed) {
                                    last_summary = Some(summary.clone());
                                    st.push(summary);
                                }
                            }
                        }
                        if let Some(summary) = last_summary {
                            std::thread::sleep(CLICK_SETTLE_DELAY);
                            if !worker_stop.load(Ordering::SeqCst) {
                                push_frame(FrameTrigger::Click, summary.label, summary.app, &mut last_fp);
                            }
                        }
                    }
                }

                // Check clear visual screen change.
                push_frame(
                    FrameTrigger::Change,
                    tr!("Zmiana na ekranie", "Screen change").into(),
                    None,
                    &mut last_fp,
                );

                let captured_count = worker_candidates.lock().unwrap_or_else(|e| e.into_inner()).len();
                let click_count = worker_steps.lock().unwrap_or_else(|e| e.into_inner()).len();
                emit_live(
                    &worker_app,
                    &NarrationLiveStatus {
                        active: true,
                        session_id: worker_session.clone(),
                        source_label: worker_label.clone(),
                        elapsed_ms: started.elapsed().as_millis() as u64,
                        frame_count: captured_count.min(max_cap),
                        captured_count,
                        max_frames: max_cap,
                        click_count,
                        clicks_enabled,
                        wayland_mode,
                        notice: worker_notice.clone(),
                        stopped_reason: None,
                    },
                );
            }

            // Capture final end frame if not cancelled.
            if !worker_cancel.load(Ordering::SeqCst) {
                push_frame(
                    FrameTrigger::End,
                    tr!("Stan końcowy", "Final state").into(),
                    None,
                    &mut last_fp,
                );
            }
        })
        .map_err(|e| {
            #[cfg(feature = "voice")]
            crate::voice::stop_narration(&app, true);
            if clicks_enabled {
                let _ = super::replay::stop_recording_sync(&app, true);
            }
            store::wipe_session_dir(&root, &session_id);
            e.to_string()
        })?;

    *ACTIVE.lock().unwrap_or_else(|e| e.into_inner()) = Some(ActiveNarration {
        session_id,
        source_label: label,
        started,
        max_frames: max_cap,
        clicks_enabled,
        wayland_mode,
        stop,
        cancel,
        candidates,
        steps,
        worker: Some(worker),
    });

    Ok(initial)
}

#[tauri::command]
pub async fn narration_stop(app: AppHandle, cancel: Option<bool>) -> Result<NarrationDraft, String> {
    let cancel = cancel.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).take();
        let Some(mut active) = active else {
            return Ok(NarrationDraft {
                session_id: String::new(),
                source_label: String::new(),
                duration_ms: 0,
                clicks_enabled: false,
                wayland_mode: is_wayland_session(),
                max_frames: core::DEFAULT_MAX_FRAMES,
                total_captured: 0,
                dropped_count: 0,
                overflowed: false,
                frames: Vec::new(),
                steps: Vec::new(),
                stopped_reason: Some(if cancel { "cancelled" } else { "finished" }.into()),
            });
        };

        if cancel {
            active.cancel.store(true, Ordering::SeqCst);
        }
        active.stop.store(true, Ordering::SeqCst);
        #[cfg(feature = "voice")]
        crate::voice::stop_narration(&app, cancel);
        let replay_draft = if active.clicks_enabled {
            Some(super::replay::stop_recording_sync(&app, cancel))
        } else {
            None
        };
        if let Some(handle) = active.worker.take() {
            let _ = handle.join();
        }
        let duration_ms = active.started.elapsed().as_millis() as u64;
        let root = narrations_root();

        if cancel || active.cancel.load(Ordering::SeqCst) {
            store::wipe_session_dir(&root, &active.session_id);
            emit_live(
                &app,
                &NarrationLiveStatus {
                    active: false,
                    session_id: active.session_id.clone(),
                    source_label: active.source_label.clone(),
                    elapsed_ms: duration_ms,
                    frame_count: 0,
                    captured_count: 0,
                    max_frames: active.max_frames,
                    click_count: 0,
                    clicks_enabled: active.clicks_enabled,
                    wayland_mode: active.wayland_mode,
                    notice: None,
                    stopped_reason: Some("cancelled".into()),
                },
            );
            return Ok(NarrationDraft {
                session_id: active.session_id,
                source_label: active.source_label,
                duration_ms,
                clicks_enabled: active.clicks_enabled,
                wayland_mode: active.wayland_mode,
                max_frames: active.max_frames,
                total_captured: 0,
                dropped_count: 0,
                overflowed: false,
                frames: Vec::new(),
                steps: Vec::new(),
                stopped_reason: Some("cancelled".into()),
            });
        }

        // Collect any trailing flushed step from replay recorder.
        let mut steps = active.steps.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(draft) = replay_draft {
            for rec in draft.steps.into_iter().skip(steps.len()) {
                if let Some(summary) = summarize_recorded_step(&rec, duration_ms) {
                    steps.push(summary);
                }
            }
        }

        let raw_candidates = std::mem::take(&mut *active.candidates.lock().unwrap_or_else(|e| e.into_inner()));
        let selection = select_frames(raw_candidates, active.max_frames);
        for dropped in &selection.dropped {
            store::overwrite_and_remove(Path::new(&dropped.path));
        }

        let mut frames_out = Vec::with_capacity(selection.kept.len());
        for frame in selection.kept {
            let Ok(bytes) = std::fs::read(&frame.path) else {
                continue;
            };
            let preview_data_url = make_preview_data_url(&bytes);
            let image_base64 = B64.encode(&bytes);
            frames_out.push(NarrationFrameOut {
                id: frame.id,
                path: frame.path,
                timestamp_ms: frame.timestamp_ms,
                trigger: frame.trigger,
                action_label: frame.action_label,
                app: frame.app,
                click_x: frame.click_x,
                click_y: frame.click_y,
                preview_data_url,
                image_base64,
            });
        }

        emit_live(
            &app,
            &NarrationLiveStatus {
                active: false,
                session_id: active.session_id.clone(),
                source_label: active.source_label.clone(),
                elapsed_ms: duration_ms,
                frame_count: frames_out.len(),
                captured_count: selection.total_captured,
                max_frames: active.max_frames,
                click_count: steps.len(),
                clicks_enabled: active.clicks_enabled,
                wayland_mode: active.wayland_mode,
                notice: None,
                stopped_reason: Some("finished".into()),
            },
        );

        Ok(NarrationDraft {
            session_id: active.session_id,
            source_label: active.source_label,
            duration_ms,
            clicks_enabled: active.clicks_enabled,
            wayland_mode: active.wayland_mode,
            max_frames: active.max_frames,
            total_captured: selection.total_captured,
            dropped_count: selection.dropped.len(),
            overflowed: selection.overflowed,
            frames: frames_out,
            steps,
            stopped_reason: Some("finished".into()),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn narration_drop_frame(app: AppHandle, session_id: String, frame_id: String) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    store::delete_frame_by_id(&narrations_root(), &session_id, &frame_id)
}

#[tauri::command]
pub fn narration_discard(app: AppHandle, session_id: String) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    store::wipe_session_dir(&narrations_root(), &session_id);
    Ok(())
}

#[tauri::command]
pub fn narration_open_screen_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let opened = crate::background::command("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        .spawn();
    #[cfg(target_os = "windows")]
    let opened = crate::background::command("explorer.exe")
        .arg("ms-settings:privacy")
        .spawn();
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    return opened.map(|_| ()).map_err(|e| e.to_string());
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    Err(tr!("Otwórz ustawienia prywatności w systemie.", "Open system privacy settings.").into())
}
