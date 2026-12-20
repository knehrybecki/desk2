//! Microphone capture and offline recognition have independent lifetimes.
//! Releasing the key closes the input stream but must still deliver its final.
mod mic;
pub mod model;
pub mod shortcuts;
mod stt;
pub mod tts;
mod vad;

use model::Model;
use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};
use tauri::{AppHandle, Emitter, Manager};

/// Consumer that owns a microphone capture session.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MicOwner {
    Call,
    Live,
    Hold,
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

    fn begin_with_owner(
        &mut self,
        held: bool,
        owner: Option<MicOwner>,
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
}

#[derive(Default)]
struct Mic(Mutex<Controls>);

pub fn setup(app: &AppHandle, support: &Path) {
    app.manage(Model::new(support));
    let reverb = Arc::new(tts::ReverbModel::new(support));
    let reverb_check = reverb.clone();
    let _ = thread::Builder::new()
        .name("voice-tts-check".into())
        .spawn(move || {
            let _ = reverb_check.refresh_ready();
        });
    app.manage(reverb.clone());
    app.manage(tts::Tts::new(support, reverb));
    app.manage(Mic::default());
    app.manage(stt::Stt::new());
    shortcuts::setup(app, support);
}

fn error(app: &AppHandle, message: String) {
    let _ = app.emit_to(
        "main",
        "voice://error",
        serde_json::json!({ "message": message }),
    );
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
    let _ = app.emit_to("main", "voice://state", payload);
}

fn start(app: &AppHandle, held: bool, owner: Option<MicOwner>) -> Result<(), String> {
    let mic = app.state::<Mic>();
    let mut controls = mic.0.lock().unwrap();
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err(tr!("Desk jest zablokowany", "Desk is locked").into());
    }
    if controls.same_active(held, owner) {
        return Ok(());
    }
    if !app.state::<Model>().installed() {
        return Err(tr!("Najpierw pobierz model Parakeet", "Download Parakeet first").into());
    }
    let (prev, worker) = controls.begin_with_owner(held, owner);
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
                error(&handle, e);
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
    listening(
        app,
        true,
        held,
        Some(worker.id),
        worker.owner,
        worker.hold_id,
    );
    Ok(())
}

fn stop(app: &AppHandle, held_only: bool) {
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
}

/// `language` and `wake_word` are accepted for the frontend's
/// `VoiceStartOptions`; Parakeet v3 detects the language itself and the
/// agent trigger is fixed to "Desk".
#[tauri::command]
pub fn voice_start(
    app: AppHandle,
    language: Option<String>,
    model_id: Option<String>,
    wake_word: Option<String>,
    owner: Option<MicOwner>,
) -> Result<(), String> {
    let _ = (language, wake_word);
    if let Some(id) = model_id
        && id != model::MODEL_ID
    {
        return Err(format!("Nieznany model: {id}"));
    }
    start(&app, false, owner)
}

#[tauri::command]
pub fn voice_stop(app: AppHandle) {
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
