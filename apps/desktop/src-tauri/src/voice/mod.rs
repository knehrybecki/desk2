//! Microphone capture and offline recognition have independent lifetimes.
//! Releasing the key closes the input stream but must still deliver its final.
pub mod engine;
pub mod keys;
pub mod live;
mod diarize;
mod mic;
pub mod native_dictate;
mod reverb_download;
mod reverb_session;
pub mod model;
mod playback;
pub mod shortcuts;
mod stt;
mod tools;
mod system_audio;
pub mod transcription;
mod transcription_agent;
mod transcription_flow;
pub mod tts;
mod vad;
mod wake;

use model::{Model, WhisperModel};
use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Instant,
};
use tauri::{AppHandle, Emitter, Manager};

/// Consumer that owns a microphone capture session.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MicOwner {
    Chat,
    Call,
    Live,
    Hold,
    Wake,
}

#[derive(Default)]
struct Controls {
    current: Option<Session>,
    // Invalidate queued recognition too when Desk locks, even after key-up.
    cancelled: Arc<AtomicBool>,
    next_id: u64,
    next_hold_id: u64,
}

impl Controls {
    fn same_active(&self, held: bool, owner: Option<MicOwner>) -> bool {
        let Some(cur) = &self.current else {
            return false;
        };
        if held {
            cur.held
        } else {
            !cur.held && owner.is_some() && cur.owner == owner
        }
    }

    #[cfg(test)]
    fn begin(&mut self, held: bool) -> Session {
        self.begin_with_owner(held, None).1
    }

    #[cfg(test)]
    fn begin_with_owner(
        &mut self,
        held: bool,
        owner: Option<MicOwner>,
    ) -> (Option<Session>, Session) {
        self.begin_with_wake(held, owner, None)
    }

    fn begin_with_wake(
        &mut self,
        held: bool,
        owner: Option<MicOwner>,
        wake_word: Option<String>,
    ) -> (Option<Session>, Session) {
        let prev = self.current.take().map(|s| {
            s.running.store(false, Ordering::Release);
            s.displaced.store(true, Ordering::Release);
            s
        });
        self.next_id += 1;
        let (effective_owner, hold_id) = if held {
            self.next_hold_id += 1;
            (Some(MicOwner::Hold), Some(self.next_hold_id))
        } else {
            (owner, None)
        };
        let session = Session {
            id: self.next_id,
            owner: effective_owner,
            hold_id,
            running: Arc::new(AtomicBool::new(true)),
            displaced: Arc::new(AtomicBool::new(false)),
            cancelled: self.cancelled.clone(),
            held,
            wake: wake_word.map(|phrase| Arc::new(Mutex::new(wake::WakeGate::new(phrase)))),
            started: Instant::now(),
        };
        self.current = Some(session.clone());
        (prev, session)
    }

    fn stop_session(&mut self, held_only: bool) -> Option<Session> {
        let session = self.current.take_if(|s| !held_only || s.held)?;
        session.running.store(false, Ordering::Release);
        Some(session)
    }

    #[cfg(test)]
    fn stop(&mut self, held_only: bool) -> bool {
        self.stop_session(held_only).is_some()
    }

    fn cancel_session(&mut self) -> Option<Session> {
        self.cancelled.store(true, Ordering::Release);
        self.cancelled = Arc::default();
        self.stop_session(false)
    }

    #[cfg(test)]
    fn cancel(&mut self) -> bool {
        self.cancel_session().is_some()
    }
}

#[derive(Clone)]
struct Session {
    id: u64,
    owner: Option<MicOwner>,
    hold_id: Option<u64>,
    running: Arc<AtomicBool>,
    displaced: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
    held: bool,
    wake: Option<Arc<Mutex<wake::WakeGate>>>,
    started: Instant,
}

impl Session {
    fn running(&self) -> bool {
        self.running.load(Ordering::Acquire)
    }

    fn displaced(&self) -> bool {
        self.displaced.load(Ordering::Acquire)
    }

    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }

    fn stale(&self, partial: bool) -> bool {
        self.cancelled() || self.displaced()
            || ((partial || self.wake.is_some()) && !self.running())
    }
}

#[derive(Default)]
struct Mic(Mutex<Controls>);

pub fn setup(app: &AppHandle, support: &Path) {
    app.manage(Model::new(support));
    app.manage(WhisperModel::new(support));
    let reverb = Arc::new(tts::ReverbModel::new(support));
    let piper = Arc::new(tts::PiperModel::new(support));
    let reverb_check = reverb.clone();
    let piper_check = piper.clone();
    let _ = thread::Builder::new()
        .name("voice-tts-check".into())
        .spawn(move || {
            let _ = reverb_check.refresh_ready();
            let _ = piper_check.refresh_ready();
        });
    app.manage(reverb.clone());
    app.manage(piper.clone());
    app.manage(tts::Tts::new(support, reverb, piper));
    app.manage(Mic::default());
    app.manage(stt::Stt::new());
    app.manage(engine::EngineHub::new(
        std::sync::Arc::new(keys::OsKeychain),
        support.to_path_buf(),
    ));
    app.manage(live::LiveHub::default());
    app.manage(native_dictate::NativeDictateHub::default());
    transcription::setup(app, support);
    shortcuts::setup(app, support);
}

fn error(app: &AppHandle, message: String) {
    let _ = app.emit_to(
        "main",
        "voice://error",
        serde_json::json!({ "message": message }),
    );
}

fn capture_error(app: &AppHandle, session: &Session, message: String) {
    let _ = app.emit_to("main", "voice://error", serde_json::json!({
        "message": message, "owner": session.owner, "captureId": session.id,
    }));
}

/// `held`: the session is a hold-to-talk one (Fn or the shortcut kept down).
fn listening(
    app: &AppHandle,
    listening: bool,
    held: bool,
    capture_id: Option<u64>,
    owner: Option<MicOwner>,
    hold_id: Option<u64>,
) {
    let mut payload = serde_json::json!({ "listening": listening, "held": held });
    if let Some(id) = capture_id {
        payload["captureId"] = serde_json::json!(id);
    }
    if let Some(owner) = owner {
        payload["owner"] = serde_json::to_value(owner).unwrap_or(serde_json::Value::Null);
    }
    if let Some(hold_id) = hold_id {
        payload["holdId"] = serde_json::json!(hold_id);
    }
    crate::freefall::emit_ui(app, "voice://state", payload);
}

fn start(app: &AppHandle, held: bool, owner: Option<MicOwner>) -> Result<(), String> {
    start_with_wake_and_provider(app, held, owner, None, None)
}

fn start_with_wake(app: &AppHandle, held: bool, owner: Option<MicOwner>, wake_word: Option<String>) -> Result<(), String> {
    start_with_wake_and_provider(app, held, owner, wake_word, None)
}

fn start_with_wake_and_provider(
    app: &AppHandle,
    held: bool,
    owner: Option<MicOwner>,
    wake_word: Option<String>,
    provider: Option<String>,
) -> Result<(), String> {
    if transcription::is_active(app) {
        return Err("Najpierw zakończ transkrypcję, aby użyć mikrofonu w innym trybie.".into());
    }
    if matches!(owner, Some(MicOwner::Chat | MicOwner::Hold)) {
        if let Some(tts) = app.try_state::<tts::Tts>() {
            tts.stop();
        }
    }
    if app.try_state::<live::LiveHub>().is_some_and(|l| l.is_running()) {
        return Err("Trwa natywna rozmowa głosowa (Antigravity / Codex / Claude). Najpierw ją zakończ.".into());
    }
    // Strictly honor the user's configured speech provider (Claude `/voice`, Antigravity `/voice dictate`,
    // or Codex `/transcribe`) for dictation (`Chat` / `Hold`). NEVER silently fall back to local Whisper
    // when the user configured a subscription provider.
    // For `Call` (which only runs when the user explicitly selected `Lokalny` live voice), use native_dictate
    // only if a non-local `provider` was explicitly requested.
    let native_provider = match owner {
        Some(MicOwner::Chat | MicOwner::Hold) => match provider.as_deref() {
            Some(p) => native_dictate::NativeDictateProvider::parse(p),
            None => native_dictate::saved_provider(),
        },
        Some(MicOwner::Call) => provider
            .as_deref()
            .and_then(native_dictate::NativeDictateProvider::parse),
        _ => None,
    };
    if let Some(np) = native_provider {
        // Stop any running local mic session before handing CoreAudio to the native CLI.
        stop(app, false);
        let (capture_id, hold_id) = {
            let mic = app.state::<Mic>();
            let mut controls = mic.0.lock().unwrap();
            controls.next_id += 1;
            let hid = if held {
                controls.next_hold_id += 1;
                Some(controls.next_hold_id)
            } else {
                None
            };
            (controls.next_id, hid)
        };
        return native_dictate::start(app, np, capture_id, owner, held, hold_id);
    }
    native_dictate::cancel(app);
    let mic = app.state::<Mic>();
    let mut controls = mic.0.lock().unwrap();
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err(tr!("Desk jest zablokowany", "Desk is locked").into());
    }
    if controls.same_active(held, owner) && controls.current.as_ref().is_some_and(|session| {
        session.wake.as_ref().map(|gate| gate.lock().unwrap().phrase().to_string()) == wake_word
    }) {
        if let Some(cur) = controls.current.as_ref() {
            // Re-emit listening=true with the current captureId so a newly mounted
            // chat dictation / Freefall listener binds the active capture immediately.
            listening(app, true, cur.held, Some(cur.id), cur.owner, cur.hold_id);
        }
        return Ok(());
    }
    if !app.state::<WhisperModel>().installed() && !app.state::<Model>().installed() {
        return Err(tr!(
            "Najpierw pobierz model mowy (Whisper Small PL lub Parakeet)",
            "Download a speech model (Whisper Small PL or Parakeet) first"
        )
        .into());
    }
    // A background listener never steals a call/hold, including a start racing its ready event.
    if owner == Some(MicOwner::Wake) && controls.current.as_ref().is_some_and(|s| s.owner != Some(MicOwner::Wake)) {
        return Err("Mikrofon jest teraz używany przez rozmowę lub dyktowanie.".into());
    }
    let (prev, worker) = controls.begin_with_wake(held, owner, wake_word);
    let handle = app.clone();
    let thread_worker = worker.clone();
    let result = thread::Builder::new()
        .name("voice-mic".into())
        .spawn(move || {
            let result = mic::capture(&handle, &thread_worker);
            // An older stream finishing must never stop a subsequent hold.
            let mic = handle.state::<Mic>();
            let mut controls = mic.0.lock().unwrap();
            if thread_worker.running() {
                thread_worker.running.store(false, Ordering::Release);
                controls.current = None;
                listening(
                    &handle,
                    false,
                    thread_worker.held,
                    Some(thread_worker.id),
                    thread_worker.owner,
                    thread_worker.hold_id,
                );
            }
            if let Err(e) = result
                && !thread_worker.cancelled()
                && !thread_worker.displaced()
            {
                capture_error(&handle, &thread_worker, e);
            }
        });
    if let Some(prev) = prev {
        listening(
            app,
            false,
            prev.held,
            Some(prev.id),
            prev.owner,
            prev.hold_id,
        );
    }
    if let Err(e) = result {
        controls.stop_session(false);
        return Err(e.to_string());
    }
    // The capture thread emits listening=true only after permission and stream.play() succeed.
    Ok(())
}

fn stop(app: &AppHandle, held_only: bool) {
    let _ = native_dictate::stop(app, held_only);
    let mic = app.state::<Mic>();
    let mut controls = mic.0.lock().unwrap();
    if let Some(session) = controls.stop_session(held_only) {
        listening(
            app,
            false,
            session.held,
            Some(session.id),
            session.owner,
            session.hold_id,
        );
    }
}

pub fn cancel(app: &AppHandle) {
    app.state::<tts::Tts>().stop();
    native_dictate::cancel(app);
    transcription::cancel(app);
    let mic = app.state::<Mic>();
    let mut controls = mic.0.lock().unwrap();
    if let Some(session) = controls.cancel_session() {
        listening(
            app,
            false,
            session.held,
            Some(session.id),
            session.owner,
            session.hold_id,
        );
    }
}

pub fn running(app: &AppHandle) -> bool {
    app.state::<Mic>().0.lock().unwrap().current.is_some()
        || app.try_state::<native_dictate::NativeDictateHub>().is_some_and(|h| h.is_active())
        || transcription::is_active(app)
}

/// Local or native provider recognition; wake capture publishes only commands addressed to the configured phrase.
#[tauri::command]
pub fn voice_start(
    app: AppHandle,
    language: Option<String>,
    model_id: Option<String>,
    wake_word: Option<String>,
    owner: Option<MicOwner>,
    provider: Option<String>,
) -> Result<(), String> {
    let _ = language; // The current local recognizer detects language itself.
    if let Some(id) = model_id
        && id != model::MODEL_ID
        && id != model::WHISPER_PL_MODEL_ID
    {
        return Err(format!("Nieznany model: {id}"));
    }
    let wake_word = if owner == Some(MicOwner::Wake) {
        Some(wake::phrase(wake_word.as_deref())?)
    } else { None };
    start_with_wake_and_provider(&app, false, owner, wake_word, provider)
}

#[tauri::command]
pub fn voice_stop(app: AppHandle, owner: Option<MicOwner>, capture_id: Option<u64>) {
    if owner.is_some() || capture_id.is_some() {
        let mic = app.state::<Mic>();
        let mut controls = mic.0.lock().unwrap();
        if !controls.current.as_ref().is_some_and(|session| {
            owner.is_none_or(|owner| session.owner == Some(owner)) && capture_id.is_none_or(|id| session.id == id)
        }) {
            drop(controls);
            let _ = native_dictate::stop(&app, false);
            return;
        }
        if let Some(session) = controls.stop_session(false) {
            listening(&app, false, session.held, Some(session.id), session.owner, session.hold_id);
        }
        return;
    }
    stop(&app, false);
}

#[test]
fn release_only_stops_a_hold_and_lock_invalidates_even_pending_finals() {
    let mut controls = Controls::default();
    let held = controls.begin(true);
    assert!(controls.stop(true));
    assert!(!held.running() && !held.cancelled());
    let manual = controls.begin(false);
    assert!(!controls.stop(true));
    assert!(manual.running());
    assert!(controls.cancel());
    assert!(held.cancelled() && manual.cancelled());
    assert!(!manual.running());
    let next = controls.begin(true);
    assert!(next.running() && !next.cancelled());
}

#[test]
fn handover_displaces_previous_owner_and_tags_distinct_captures_and_holds() {
    let mut controls = Controls::default();
    let (prev, call) = controls.begin_with_owner(false, Some(MicOwner::Call));
    assert!(prev.is_none());
    assert_eq!(call.owner, Some(MicOwner::Call));
    assert_eq!(call.hold_id, None);
    assert!(controls.same_active(false, Some(MicOwner::Call)));
    assert!(!controls.same_active(false, Some(MicOwner::Live)));

    let (prev, live) = controls.begin_with_owner(false, Some(MicOwner::Live));
    let displaced = prev.unwrap();
    assert_eq!(displaced.id, call.id);
    assert!(!displaced.running() && displaced.displaced() && !displaced.cancelled());
    assert_ne!(live.id, call.id);
    assert_eq!(live.owner, Some(MicOwner::Live));
    assert!(live.running() && !live.displaced());

    let (prev, hold1) = controls.begin_with_owner(true, Some(MicOwner::Hold));
    assert_eq!(prev.unwrap().id, live.id);
    assert!(live.displaced() && !live.running());
    assert_eq!(hold1.owner, Some(MicOwner::Hold));
    assert_eq!(hold1.hold_id, Some(1));
    assert!(controls.same_active(true, Some(MicOwner::Hold)));

    // Normal hold release must NOT mark displaced or cancelled so vad.finish() flushes.
    let stopped = controls.stop_session(true).unwrap();
    assert_eq!(stopped.id, hold1.id);
    assert!(!hold1.running() && !hold1.displaced() && !hold1.cancelled());

    let (prev, hold2) = controls.begin_with_owner(true, Some(MicOwner::Hold));
    assert!(prev.is_none());
    assert_ne!(hold2.id, hold1.id);
    assert_eq!(hold2.hold_id, Some(2));
}

#[test]
fn stopping_wake_drops_pending_commands_but_hold_release_keeps_its_final() {
    let mut controls = Controls::default();
    let (_, wake) = controls.begin_with_wake(false, Some(MicOwner::Wake), Some("hej desk".into()));
    assert!(!wake.stale(false));
    controls.stop_session(false);
    assert!(wake.stale(false));
    let held = controls.begin(true);
    controls.stop_session(true);
    assert!(!held.stale(false));
    assert!(held.stale(true));
}
