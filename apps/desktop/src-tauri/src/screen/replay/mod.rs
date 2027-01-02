//! "Pokaż raz, Desk powtórzy": steps the person has shown once, kept by the names of what they pressed and never by the
//! place, and done again without an agent (docs/badania/pokaz-raz-desk-powtorzy.md).
//!
//! `target` finds a control again, `play` does one step after another, `store` keeps the recordings,
//! `sensitive` holds password/card/IBAN/PESEL/forbidden-app rules, and `record` drives the recording state machine.
//! None of those knows an OS, so their rules are tested without a screen. `mac` binds them to macOS Accessibility and
//! the `guard.rs` event monitor; `linux` binds them to Linux X11 (AT-SPI2 + XInput2) and refuses Wayland honestly.
pub(crate) mod browser;
#[cfg(any(target_os = "linux", test))]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) mod linux;
#[cfg(target_os = "macos")]
pub(crate) mod mac;
pub(crate) mod play;
pub(crate) mod record;
pub(crate) mod sensitive;
pub(crate) mod store;
pub(crate) mod target;
pub(crate) mod trace;
#[cfg(any(target_os = "windows", test))]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) mod win;

use play::{Play, Turn};
use record::{RecordDraft, RecordStatus};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use target::{Site, Target};
use tauri::{AppHandle, Manager};

pub(crate) const VERSION: u32 = 1;
/// More than this is not one thing that somebody does by hand.
pub(crate) const MOST_STEPS: usize = 200;
const MOST_TEXT: usize = 2000;
/// Consent buttons become active only after 700 ms (prevents accidental double-click approval).
const CONSENT_WAIT: Duration = Duration::from_millis(700);
/// Maximum age of a witnessed hardware click in Desk's window or bar.
const CONSENT_CLICK_AGE: Duration = Duration::from_secs(1);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ReplayOriginKind {
    Manual,
    Agent,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplayOrigin {
    pub kind: ReplayOriginKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ReplayEngine {
    #[default]
    Desktop,
    Browser,
}

fn is_default_engine(engine: &ReplayEngine) -> bool {
    *engine == ReplayEngine::Desktop
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum VerifyExpect {
    Text { text: String },
    UrlPath { path: String },
    Download { #[serde(default)] ext: String },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct Recording {
    pub version: u32,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<ReplayOrigin>,
    #[serde(default, skip_serializing_if = "is_default_engine")]
    pub engine: ReplayEngine,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keys: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<String>,
    pub steps: Vec<Step>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct Step {
    /// What the person calls it. It changes nothing about what is done or asked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(flatten)]
    pub act: Act,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "do", rename_all = "lowercase")]
pub(crate) enum Act {
    Open {
        app: String,
    },
    /// Opens a web page in Desk's browser (new tab by default, or reuses an open tab on the same site when `reuse_tab` is true).
    Navigate {
        url: String,
        site: Site,
        #[serde(default, rename = "reuseTab")]
        reuse_tab: bool,
    },
    Press {
        target: Target,
        /// The state it had afterwards: a box that is ticked already is not pressed, or it would be cleared.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<i64>,
        /// Nothing was to be seen after it when it was recorded, so nothing is waited for.
        #[serde(default)]
        quiet: bool,
    },
    Type {
        target: Target,
        text: String,
        /// The person gives the text before each start; `text` is the last one.
        #[serde(default)]
        ask: bool,
        /// Something stood in the field when it was recorded, so it may be replaced.
        #[serde(default)]
        replace: bool,
    },
    /// Chooses an option from a `<select>` dropdown in Desk's browser.
    Select {
        target: Target,
        value: String,
        #[serde(default)]
        ask: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        options: Vec<String>,
    },
    /// A combination such as `cmd+c`. What is in the clipboard is never kept.
    Keys {
        /// The window and what had the keyboard in it: the same keys mean something else elsewhere.
        target: Target,
        combo: String,
        #[serde(default)]
        quiet: bool,
    },
    /// A password: only the person types it, and nothing about it is kept.
    Yourself {
        target: Target,
    },
    /// Verifies that a confirmation appeared after saving/submitting. Never retries the preceding step.
    Verify {
        site: Site,
        expect: VerifyExpect,
    },
}

impl Recording {
    /// Files can be edited by hand, and a step that makes no sense must not be found out half way.
    pub fn check(&self) -> Result<(), String> {
        let bad = |why: &str| Err(format!("Invalid recording: {why}"));
        if self.version != VERSION {
            return bad("version");
        }
        if !store::is_id(&self.id) {
            return bad("id");
        }
        if self.steps.is_empty() || self.steps.len() > MOST_STEPS {
            return bad("number of steps");
        }
        for step in &self.steps {
            match &step.act {
                Act::Open { app } if app.trim().is_empty() => return bad("application"),
                Act::Navigate { url, site, .. } if !site.known() || sensitive::site_from_url(url) != *site => return bad("page"),
                // A new line would press Return, a tab would go to another field: nobody would be asked about those.
                Act::Type { text, .. } if !typable(text) => return bad("text"),
                Act::Select { value, .. } if !typable(value) => return bad("text"),
                Act::Press { target, .. } | Act::Type { target, .. } | Act::Select { target, .. } | Act::Keys { target, .. } if target.secret => return bad("password"),
                Act::Yourself { target } if !target.secret => return bad("password"),
                // Which page it was nobody would know.
                Act::Press { target, .. } | Act::Type { target, .. } | Act::Select { target, .. } | Act::Yourself { target } if target.on_site() && !target.site.known() => return bad("page"),
                Act::Keys { target, .. } if !target.site.known() => return bad("page"),
                Act::Keys { combo, .. } => {
                    super::keys::parse_combo(combo)?;
                }
                Act::Verify { site, expect } => {
                    if !site.known() {
                        return bad("page");
                    }
                    match expect {
                        VerifyExpect::Text { text } if text.trim().is_empty() => return bad("verify"),
                        VerifyExpect::UrlPath { path } if path.trim().is_empty() => return bad("verify"),
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }
}

pub(crate) fn typable(text: &str) -> bool {
    !text.contains(char::is_control) && text.chars().count() <= MOST_TEXT
}

fn replays_dir() -> PathBuf {
    crate::env::support_dir().join("replays")
}

// ---------------------------------------------------------------------------
// Hooks called by `guard.rs` and `lock.rs`
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
#[derive(Clone, Copy)]
pub(crate) enum PointerEvent {
    Moved,
    Down,
    Up,
    Dragged,
}

/// Rule 1: called directly inside `guard.rs`'s `NSEvent` callback.
/// Printable characters are dropped right here without ever leaving this function.
#[cfg(target_os = "macos")]
pub(crate) fn on_mac_key(keycode: u16, cmd: bool, ctrl: bool, alt: bool, shift: bool) {
    match sensitive::classify_mac_key(keycode, cmd, ctrl, alt, shift) {
        sensitive::KeyAction::Combo(combo) => mac::push_raw_event(record::RawEvent::KeyCombo(combo)),
        sensitive::KeyAction::TypingActivity => mac::push_raw_event(record::RawEvent::TypingActivity),
        sensitive::KeyAction::Ignored => {}
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn on_mac_pointer(phase: PointerEvent, x: f64, y: f64) {
    let event = match phase {
        PointerEvent::Moved => record::RawEvent::PointerMoved { x, y },
        PointerEvent::Down => record::RawEvent::MouseDown { x, y },
        PointerEvent::Up => record::RawEvent::MouseUp { x, y },
        PointerEvent::Dragged => record::RawEvent::MouseDragged { x, y },
    };
    mac::push_raw_event(event);
}

static CONSENT_CLICK: Mutex<Option<Instant>> = Mutex::new(None);

/// Witnessed physical click inside Desk's main window or bar (for replay's safety brake).
#[cfg_attr(not(any(target_os = "macos", target_os = "linux", target_os = "windows")), allow(dead_code))]
pub(crate) fn witness_consent_click(now: Instant) {
    *CONSENT_CLICK.lock().unwrap_or_else(|e| e.into_inner()) = Some(now);
}

#[cfg_attr(not(any(target_os = "macos", target_os = "linux", target_os = "windows")), allow(dead_code))]
pub(crate) fn clear_consent_click() {
    *CONSENT_CLICK.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

#[cfg_attr(not(any(target_os = "macos", target_os = "linux", target_os = "windows")), allow(dead_code))]
pub(crate) fn take_consent_click(now: Instant) -> bool {
    CONSENT_CLICK
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
        .is_some_and(|at| now.saturating_duration_since(at) < CONSENT_CLICK_AGE)
}

/// Called by `guard.rs` on `Esc Esc`.
pub(crate) fn stop_on_escape(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    mac::stop_recording_with_reason(app, record::StopReason::Escape);
    #[cfg(target_os = "linux")]
    linux::stop_recording_with_reason(app, record::StopReason::Escape);
    #[cfg(target_os = "windows")]
    win::stop_recording_with_reason(app, record::StopReason::Escape);
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    let _ = app;
}

/// Called by `lock.rs` when Desk locks.
pub(crate) fn stop_on_lock(app: &AppHandle) {
    stop_playback_on_escape();
    clear_consent_click();
    crate::browser_tool::clear_all_traces();
    #[cfg(target_os = "macos")]
    mac::stop_recording_with_reason(app, record::StopReason::DeskLocked);
    #[cfg(target_os = "linux")]
    linux::stop_recording_with_reason(app, record::StopReason::DeskLocked);
    #[cfg(target_os = "windows")]
    win::stop_recording_with_reason(app, record::StopReason::DeskLocked);
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    let _ = app;
}

// ---------------------------------------------------------------------------
// Active playback state (one replay at a time)
// ---------------------------------------------------------------------------

struct PlaybackSession {
    id: String,
    engine: ReplayEngine,
    play: Play,
    total: usize,
    epoch: u64,
    asked_at: Option<Instant>,
}

static PLAYBACK: Mutex<Option<PlaybackSession>> = Mutex::new(None);
static PLAY_STOP: AtomicBool = AtomicBool::new(false);
static PLAYING_ACTIVE: AtomicBool = AtomicBool::new(false);

pub(crate) fn is_playing() -> bool {
    PLAYING_ACTIVE.load(Ordering::Relaxed)
        || PLAYBACK.lock().unwrap_or_else(|e| e.into_inner()).is_some()
}

pub(crate) fn stop_playback_on_escape() {
    PLAY_STOP.store(true, Ordering::SeqCst);
    PLAYING_ACTIVE.store(false, Ordering::SeqCst);
    *PLAYBACK.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayStatus {
    pub id: String,
    pub at: usize,
    pub total: usize,
    pub turn: Turn,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplayList {
    pub recordings: Vec<Recording>,
    pub broken: Vec<String>,
}

struct PlayingGuard;

impl Drop for PlayingGuard {
    fn drop(&mut self) {
        PLAYING_ACTIVE.store(false, Ordering::SeqCst);
    }
}

fn drive_with_hands(app: AppHandle, mut session: PlaybackSession, hands: &mut dyn play::Hands, check: play::Check) -> Result<PlayStatus, String> {
    loop {
        check()?;
        let turn = session.play.step(hands, check)?;
        let status = PlayStatus {
            id: session.id.clone(),
            at: session.play.at(),
            total: session.total,
            turn: turn.clone(),
        };
        crate::freefall::emit_ui(&app, "replay://play", status.clone());
        match turn {
            Turn::Next => continue,
            Turn::Ask { .. } => {
                session.asked_at = Some(Instant::now());
                *PLAYBACK.lock().unwrap_or_else(|e| e.into_inner()) = Some(session);
                return Ok(status);
            }
            Turn::Yourself => {
                session.asked_at = None;
                *PLAYBACK.lock().unwrap_or_else(|e| e.into_inner()) = Some(session);
                return Ok(status);
            }
            Turn::Done | Turn::Stop(_) => {
                return Ok(status);
            }
        }
    }
}

fn drive_playback(app: AppHandle, session: PlaybackSession) -> Result<PlayStatus, String> {
    PLAYING_ACTIVE.store(true, Ordering::SeqCst);
    let _guard = PlayingGuard;
    let check_app = app.clone();
    let epoch = session.epoch;
    let check = move || -> Result<(), String> {
        check_app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        if PLAY_STOP.load(Ordering::SeqCst) {
            return Err(tr!("Powtórka zatrzymana.", "Replay stopped.").into());
        }
        if super::computer_locked() {
            return Err(tr!("Ekran jest zablokowany. Powtórka zatrzymana.", "Screen is locked. Replay stopped.").into());
        }
        crate::computer::require_not_paused(&check_app)
    };
    if session.engine == ReplayEngine::Browser {
        let mut hands = browser::BrowserHands::new(app.clone(), &check);
        return drive_with_hands(app, session, &mut hands, &check);
    }
    #[cfg(target_os = "macos")]
    {
        let mut hands = mac::MacHands::new(&check);
        return drive_with_hands(app, session, &mut hands, &check);
    }
    #[cfg(target_os = "linux")]
    {
        let mut hands = linux::LinuxHands::new(&check)?;
        return drive_with_hands(app, session, &mut hands, &check);
    }
    #[cfg(target_os = "windows")]
    {
        let mut hands = win::WinHands::new(&check);
        return drive_with_hands(app, session, &mut hands, &check);
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        Err(
            tr!(
                "Uruchamianie powtórek nie jest obsługiwane na tym systemie.",
                "Running replays is not supported on this platform."
            )
            .into(),
        )
    }
}

/// Validates consent timing (700 ms minimum) before allowing a risky step to proceed.
fn check_consent_delay(asked_at: Option<Instant>, now: Instant) -> Result<(), String> {
    let Some(asked_at) = asked_at else {
        return Err(tr!("Brak aktywnego pytania hamulca.", "No active safety brake question.").into());
    };
    if now.saturating_duration_since(asked_at) < CONSENT_WAIT {
        return Err(
            tr!(
                "Poczekaj chwilę przed zatwierdzeniem kroku (hamulec bezpieczeństwa).",
                "Wait a moment before confirming this step (safety brake)."
            )
            .into(),
        );
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Tauri commands (main window only via ACL in build.rs + capabilities/default.json)
// ---------------------------------------------------------------------------

#[tauri::command]
pub(crate) fn replay_list(app: AppHandle) -> Result<ReplayList, String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    let (recordings, broken) = store::list(&replays_dir())?;
    Ok(ReplayList { recordings, broken })
}

#[tauri::command]
pub(crate) fn replay_get(app: AppHandle, id: String) -> Result<Recording, String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    store::load(&replays_dir(), &id)
}

#[tauri::command]
pub(crate) fn replay_save(app: AppHandle, recording: Recording) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    let dir = replays_dir();
    store::save(&dir, &recording)?;
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    {
        #[cfg(target_os = "macos")]
        let images = mac::take_pending_images();
        #[cfg(target_os = "linux")]
        let images = linux::take_pending_images();
        #[cfg(target_os = "windows")]
        let images = win::take_pending_images();
        for (idx, mut png) in images {
            // Rule 7: only save button thumbnails for non-field, non-secret Press steps.
            let is_press = recording
                .steps
                .get(idx)
                .is_some_and(|s| matches!(&s.act, Act::Press { target, .. } if !target.secret));
            if is_press {
                let _ = store::save_image(&dir, &recording.id, idx, &png);
            }
            sensitive::wipe_bytes(&mut png);
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn replay_delete(app: AppHandle, id: String) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    store::delete(&replays_dir(), &id)
}

#[tauri::command]
pub(crate) async fn replay_record_start(app: AppHandle) -> Result<RecordStatus, String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || mac::start_recording(&app))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(target_os = "linux")]
    {
        tauri::async_runtime::spawn_blocking(move || linux::start_linux_recording(&app))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || win::start_win_recording(&app))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        Err(
            tr!(
                "Nagrywanie kroków nie jest obsługiwane na tym systemie.",
                "Step recording is not supported on this platform."
            )
            .into(),
        )
    }
}

#[tauri::command]
pub(crate) async fn replay_record_stop(app: AppHandle, cancel: Option<bool>) -> Result<RecordDraft, String> {
    let cancel = cancel.unwrap_or(false);
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || mac::stop_recording(&app, cancel))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(target_os = "linux")]
    {
        tauri::async_runtime::spawn_blocking(move || linux::stop_linux_recording(&app, cancel))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || win::stop_win_recording(&app, cancel))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (app, cancel);
        Ok(RecordDraft {
            steps: Vec::new(),
            stopped_reason: Some(if cancel {
                record::StopReason::Cancelled
            } else {
                record::StopReason::Finished
            }),
            last_notice: None,
        })
    }
}

/// Synchronous helper used by `screen::narration` to start 7-guard step observation.
pub(crate) fn start_recording_sync(app: &AppHandle) -> Result<RecordStatus, String> {
    #[cfg(target_os = "macos")]
    {
        mac::start_recording(app)
    }
    #[cfg(target_os = "linux")]
    {
        linux::start_linux_recording(app)
    }
    #[cfg(target_os = "windows")]
    {
        win::start_win_recording(app)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = app;
        Err(
            tr!(
                "Nagrywanie kroków nie jest obsługiwane na tym systemie.",
                "Step recording is not supported on this platform."
            )
            .into(),
        )
    }
}

/// Synchronous helper used by `screen::narration` to stop or cancel 7-guard step observation.
pub(crate) fn stop_recording_sync(app: &AppHandle, cancel: bool) -> RecordDraft {
    #[cfg(target_os = "macos")]
    {
        mac::stop_recording(app, cancel).unwrap_or(RecordDraft {
            steps: Vec::new(),
            stopped_reason: Some(if cancel {
                record::StopReason::Cancelled
            } else {
                record::StopReason::Finished
            }),
            last_notice: None,
        })
    }
    #[cfg(target_os = "linux")]
    {
        linux::stop_linux_recording(app, cancel).unwrap_or(RecordDraft {
            steps: Vec::new(),
            stopped_reason: Some(if cancel {
                record::StopReason::Cancelled
            } else {
                record::StopReason::Finished
            }),
            last_notice: None,
        })
    }
    #[cfg(target_os = "windows")]
    {
        win::stop_win_recording(app, cancel).unwrap_or(RecordDraft {
            steps: Vec::new(),
            stopped_reason: Some(if cancel {
                record::StopReason::Cancelled
            } else {
                record::StopReason::Finished
            }),
            last_notice: None,
        })
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = app;
        RecordDraft {
            steps: Vec::new(),
            stopped_reason: Some(if cancel {
                record::StopReason::Cancelled
            } else {
                record::StopReason::Finished
            }),
            last_notice: None,
        }
    }
}

pub(crate) fn current_recording_status() -> RecordStatus {
    #[cfg(target_os = "macos")]
    return mac::current_status();
    #[cfg(target_os = "linux")]
    return linux::current_status();
    #[cfg(target_os = "windows")]
    return win::current_status();
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    RecordStatus {
        active: false,
        step_count: 0,
        steps: Vec::new(),
        last_notice: None,
        stopped_reason: None,
    }
}

#[tauri::command]
pub(crate) fn replay_record_state(app: AppHandle) -> Result<RecordStatus, String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    #[cfg(target_os = "macos")]
    return Ok(mac::current_status());
    #[cfg(target_os = "linux")]
    return Ok(linux::current_status());
    #[cfg(target_os = "windows")]
    return Ok(win::current_status());
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    Ok(RecordStatus {
        active: false,
        step_count: 0,
        steps: Vec::new(),
        last_notice: None,
        stopped_reason: None,
    })
}

#[tauri::command]
pub(crate) async fn replay_play_start(
    app: AppHandle,
    id: String,
    given: Option<HashMap<usize, String>>,
) -> Result<PlayStatus, String> {
    let epoch = app.state::<crate::lock::Lock>().begin_unlocked()?;
    crate::computer::require_not_paused(&app)?;
    if super::guard::recording() {
        return Err(tr!("Najpierw zakończ nagrywanie.", "Finish recording first.").into());
    }
    if app.state::<crate::computer::Controller>().acting() {
        return Err(
            tr!(
                "Agent steruje teraz ekranem. Poczekaj na zakończenie przed uruchomieniem powtórki.",
                "An agent is controlling the screen right now. Wait for it to finish before starting a replay."
            )
            .into(),
        );
    }
    let recording = store::load(&replays_dir(), &id)?;
    let engine = recording.engine;
    #[cfg(target_os = "linux")]
    if engine == ReplayEngine::Desktop {
        linux::ensure_x11_replay()?;
    }
    #[cfg(target_os = "windows")]
    if engine == ReplayEngine::Desktop {
        super::guard::ensure_replay_guard(&app);
    }
    let total = recording.steps.len();
    let play = Play::new(recording, &given.unwrap_or_default())?;
    {
        let mut slot = PLAYBACK.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() || PLAYING_ACTIVE.load(Ordering::SeqCst) {
            return Err(tr!("Jedna powtórka już działa.", "A replay is already running.").into());
        }
        *slot = None;
    }
    PLAY_STOP.store(false, Ordering::SeqCst);
    let session = PlaybackSession { id, engine, play, total, epoch, asked_at: None };
    tauri::async_runtime::spawn_blocking(move || drive_playback(app, session))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn replay_play_continue(
    app: AppHandle,
    agree: Option<bool>,
    did_it: Option<bool>,
) -> Result<PlayStatus, String> {
    let epoch = app.state::<crate::lock::Lock>().begin_unlocked()?;
    crate::computer::require_not_paused(&app)?;
    let mut session = PLAYBACK
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
        .ok_or_else(|| tr!("Brak wstrzymanej powtórki.", "No paused replay.").to_string())?;
    #[cfg(target_os = "linux")]
    if session.engine == ReplayEngine::Desktop {
        if let Err(e) = linux::ensure_x11_replay() {
            *PLAYBACK.lock().unwrap_or_else(|e| e.into_inner()) = Some(session);
            return Err(e);
        }
    }
    if session.epoch != epoch {
        return Err(tr!("Desk został zablokowany w międzyczasie. Uruchom powtórkę od nowa.", "Desk was locked meanwhile. Start the replay again.").into());
    }
    if agree == Some(true) {
        let now = Instant::now();
        if let Err(e) = check_consent_delay(session.asked_at, now) {
            *PLAYBACK.lock().unwrap_or_else(|e| e.into_inner()) = Some(session);
            return Err(e);
        }
        if !take_consent_click(now) {
            *PLAYBACK.lock().unwrap_or_else(|e| e.into_inner()) = Some(session);
            return Err(
                tr!(
                    "Zgodę musi kliknąć człowiek w oknie albo pasku Deska.",
                    "Consent must be clicked by a person in Desk's window or bar."
                )
                .into(),
            );
        }
        session.play.agree();
        session.asked_at = None;
    } else if did_it == Some(true) {
        session.play.did_it();
    }
    PLAY_STOP.store(false, Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || drive_playback(app, session))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn replay_play_stop(app: AppHandle) -> Result<(), String> {
    stop_playback_on_escape();
    let _ = app;
    Ok(())
}

/// Builds a cleaned, privacy-safe replay draft from the last SUCCEEDED browser agent turn in RAM.
/// Returns `None` when the turn failed, was interrupted, or had no repeatable browser steps.
#[tauri::command]
pub(crate) fn replay_agent_draft(app: AppHandle, chat_id: String) -> Result<Option<trace::AgentReplayDraft>, String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    let Some(turn) = crate::browser_tool::completed_trace(&chat_id) else {
        return Ok(None);
    };
    Ok(trace::clean_trace(&turn))
}

/// Reads ONLY interactive control metadata (never field values or passwords) from the open browser tab
/// for Stage 4 "Wskaż na stronie" and privacy-scoped "Zapytaj agenta".
#[tauri::command]
pub(crate) async fn replay_browser_controls(
    app: AppHandle,
    site: Option<String>,
) -> Result<browser::BrowserControlsSnapshot, String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    tauri::async_runtime::spawn_blocking(move || browser::read_controls(&app, site.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// Focuses the browser tab used by the last browser replay (e.g. after `Why::NoConfirmation`).
#[tauri::command]
pub(crate) fn replay_open_browser_tab(app: AppHandle) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    browser::open_last_replay_tab(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn consent_requires_700ms_wait_and_single_use_physical_click() {
        let t0 = Instant::now();
        assert!(check_consent_delay(None, t0).is_err());
        assert!(check_consent_delay(Some(t0), t0 + Duration::from_millis(699)).is_err());
        assert!(check_consent_delay(Some(t0), t0 + Duration::from_millis(700)).is_ok());

        clear_consent_click();
        assert!(!take_consent_click(t0));
        witness_consent_click(t0);
        assert!(take_consent_click(t0 + Duration::from_millis(200)));
        assert!(!take_consent_click(t0 + Duration::from_millis(201)), "one click counts once");
        witness_consent_click(t0);
        assert!(!take_consent_click(t0 + Duration::from_secs(2)), "stale click expires");
    }
}
