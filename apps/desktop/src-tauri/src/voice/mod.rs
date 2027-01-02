//! Microphone capture and offline recognition have independent lifetimes.
//! Releasing the key closes the input stream but must still deliver its final.
pub(crate) mod claude_live;
pub mod engine;
pub(crate) mod heard;
pub(crate) mod orders;
pub mod keys;
pub mod live;
mod live_start;
mod diarize;
mod mic;
pub mod native_dictate;
mod reverb_download;
pub(crate) mod reverb_session;
pub mod model;
pub(crate) mod playback;
pub mod shortcuts;
mod quick_key;
pub(crate) mod stt;
mod tools;
mod system_audio;
pub mod transcription;
pub(crate) mod transcription_agent;
mod transcription_flow;
pub mod tts;
pub mod user_words;
pub(crate) mod vad;
mod wake;
pub(crate) mod zonos3_model;
pub(crate) mod zonos3_session;

use model::{TINYASR_EN_MODEL_ID, TINYASR_MODEL_ID, TinyAsrEnModel, TinyAsrModel};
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
    Narration,
}

impl MicOwner {
    /// Protected against Desk's own speaker output via `CutIn` barge-in (bypassed on headphones).
    /// Hold-to-talk (`Hold`) is never gated.
    fn deaf_to_desk(self) -> bool {
        self != Self::Hold
    }

    /// The person watches their words appear as they speak.
    fn shows_words(self) -> bool {
        matches!(self, Self::Chat | Self::Hold | Self::Live | Self::Narration)
    }

    /// Nobody presses anything after a task for the screen: the silence ends it.
    fn ends_by_silence(self) -> bool {
        self == Self::Live
    }
}

/// Which recording is meant. What is left out may be anything.
#[derive(Clone, Copy, Debug, Default)]
struct Which {
    held_only: bool,
    owner: Option<MicOwner>,
    capture_id: Option<u64>,
}

impl Which {
    fn is(&self, id: u64, owner: Option<MicOwner>, held: bool) -> bool {
        (!self.held_only || held)
            && self.owner.is_none_or(|one| owner == Some(one))
            && self.capture_id.is_none_or(|one| id == one)
    }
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

    fn take(&mut self, which: Which) -> Option<Session> {
        let session = self.current.take_if(|s| which.is(s.id, s.owner, s.held))?;
        session.running.store(false, Ordering::Release);
        Some(session)
    }

    fn stop_session(&mut self, held_only: bool) -> Option<Session> {
        self.take(Which { held_only, ..Which::default() })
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
    app.manage(TinyAsrModel::new(support));
    app.manage(TinyAsrEnModel::new(support));
    let zonos3 = Arc::new(zonos3_model::Zonos3Model::new(support));
    let reverb = Arc::new(tts::ReverbModel::new(support));
    let piper = Arc::new(tts::PiperModel::new(support));
    let zonos3_check = zonos3.clone();
    let reverb_check = reverb.clone();
    let piper_check = piper.clone();
    let _ = thread::Builder::new()
        .name("voice-tts-check".into())
        .spawn(move || {
            let _ = zonos3_check.refresh_ready();
            let _ = reverb_check.refresh_ready();
            let _ = piper_check.refresh_ready();
        });
    app.manage(zonos3.clone());
    app.manage(reverb.clone());
    app.manage(piper.clone());
    app.manage(tts::Tts::new(support, zonos3, reverb, piper));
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
    // Keep TinyASR (~60 MB) warm from launch so the first spoken command never waits
    // on process startup or model loading; allow opting out via `DESK_WARM_SPEECH=0`.
    let warm_opt_out = std::env::var_os("DESK_WARM_SPEECH")
        .is_some_and(|v| matches!(v.to_str(), Some("0" | "false" | "FALSE")));
    if !warm_opt_out {
        app.state::<stt::Stt>().warm(app);
    }
    // Seamless upgrade for people who had Whisper or Parakeet on disk: fetch the configured
    // TinyASR language pack (Polish by default; preserves any manually chosen speech language)
    // automatically in the background while leaving old model files untouched until deleted.
    if model::legacy_models_bytes(&support.join("voice")) > 0 && stt::find_stt_helper().is_some() {
        if stt::configured_speech_lang() == "en" {
            if !app.state::<TinyAsrEnModel>().installed() {
                let _ = model::start_tinyasr_en_download(app);
            }
        } else if !app.state::<TinyAsrModel>().installed() {
            let _ = model::start_tinyasr_download(app);
        }
    }
}

fn error(app: &AppHandle, message: String) {
    let _ = app.emit_to(
        "main",
        "voice://error",
        serde_json::json!({ "message": message }),
    );
}

fn capture_error(app: &AppHandle, session: &Session, message: String) {
    capture_error_retryable(app, session, message, false);
}

/// What the person can put right about the microphone, and the overlay of the dictation offers a way to. Windows tells
/// a refusal only as the number of its error.
fn trouble(message: &str, denied: bool) -> Option<&'static str> {
    if denied || message.contains("0x80070005") {
        return Some("denied");
    }
    (message == mic::NO_MICROPHONE).then_some("nodevice")
}

/// The held key could not start the microphone: told where the person looks, and not as an error of anybody.
fn hold_error(app: &AppHandle, message: String) {
    let _ = app.emit_to("main", "voice://error", serde_json::json!({
        "kind": trouble(&message, mic::is_denied()),
        "message": message,
        "owner": MicOwner::Hold,
    }));
}

fn capture_error_retryable(app: &AppHandle, session: &Session, message: String, retryable: bool) {
    let _ = app.emit_to("main", "voice://error", serde_json::json!({
        "kind": trouble(&message, mic::is_denied()),
        "message": message,
        "owner": session.owner,
        "captureId": session.id,
        "retryable": retryable,
    }));
}

/// The key is down and the microphone is being switched on, which takes up to a few seconds: nobody is heard yet.
fn starting(app: &AppHandle, held: bool, capture_id: u64, owner: Option<MicOwner>, hold_id: Option<u64>) {
    if owner == Some(MicOwner::Hold) {
        let payload = serde_json::json!({ "held": held, "captureId": capture_id, "holdId": hold_id });
        crate::freefall::emit_ui(app, "voice://starting", payload);
    }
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
    crate::freefall::emit_ui(app, "voice://state", state(listening, held, capture_id, owner, hold_id));
}

/// The recording has ended by itself after a sentence, and the sentence is on its way.
fn sentence_over(app: &AppHandle, capture_id: u64, owner: Option<MicOwner>) {
    crate::freefall::emit_ui(app, "voice://state", over(capture_id, owner));
}

/// Emitted on `voice://barge-in` when the user interrupts Desk's speech so every window
/// clears its TTS queue and stops waiting on the interrupted reply.
pub(super) fn barge_in(app: &AppHandle, session: &Session, lead_ms: u32, by_word: bool) {
    let mut payload = serde_json::json!({
        "leadMs": lead_ms,
        "captureId": session.id,
        "owner": session.owner,
    });
    if by_word {
        payload["byWord"] = serde_json::json!(true);
    }
    crate::freefall::emit_ui(app, "voice://barge-in", payload);
}

fn over(capture_id: u64, owner: Option<MicOwner>) -> serde_json::Value {
    let mut payload = state(false, false, Some(capture_id), owner, None);
    payload["bySilence"] = serde_json::json!(true);
    payload
}

fn state(
    listening: bool,
    held: bool,
    capture_id: Option<u64>,
    owner: Option<MicOwner>,
    hold_id: Option<u64>,
) -> serde_json::Value {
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
    payload
}

/// Why the microphone stays off now, whoever asks for it and whatever turns it into text.
fn refusal(locked: bool, transcribing: bool) -> Option<&'static str> {
    if locked {
        return Some(tr!("Desk jest zablokowany", "Desk is locked"));
    }
    transcribing.then_some("Najpierw zakończ transkrypcję, aby użyć mikrofonu w innym trybie.")
}

fn start(app: &AppHandle, held: bool, owner: Option<MicOwner>) -> Result<(), String> {
    start_with_wake_and_provider(app, held, owner, None, None).map(|_| ())
}

fn start_with_wake(app: &AppHandle, held: bool, owner: Option<MicOwner>, wake_word: Option<String>) -> Result<(), String> {
    start_with_wake_and_provider(app, held, owner, wake_word, None).map(|_| ())
}

/// Strictly honor the user's configured speech provider (Claude `/voice`, Antigravity `/voice dictate`,
/// or Codex `/transcribe`) for dictation (`Chat` / `Hold`). NEVER silently fall back to local Whisper
/// when the user configured a subscription provider.
/// For `Call` (which only runs when the user explicitly selected `Lokalny` live voice) and `Live` (a task for
/// the screen), use native_dictate only if a non-local `provider` was explicitly requested.
fn native_provider(owner: Option<MicOwner>, requested: Option<&str>) -> Option<native_dictate::NativeDictateProvider> {
    match owner {
        Some(MicOwner::Chat | MicOwner::Hold) if requested.is_none() => native_dictate::saved_provider(),
        Some(MicOwner::Wake | MicOwner::Narration) | None => None,
        Some(_) => requested.and_then(native_dictate::NativeDictateProvider::parse),
    }
}

/// Gives the number of the recording.
fn start_with_wake_and_provider(
    app: &AppHandle,
    held: bool,
    owner: Option<MicOwner>,
    wake_word: Option<String>,
    provider: Option<String>,
) -> Result<u64, String> {
    if let Some(why) = refusal(app.state::<crate::lock::Lock>().is_locked(), transcription::is_active(app)) {
        return Err(why.into());
    }
    if matches!(owner, Some(MicOwner::Chat | MicOwner::Hold | MicOwner::Narration)) {
        if let Some(tts) = app.try_state::<tts::Tts>() {
            tts.stop();
        }
    }
    if app.try_state::<live::LiveHub>().is_some_and(|l| l.is_running()) {
        return Err("Trwa natywna rozmowa głosowa (Antigravity / Codex / Claude). Najpierw ją zakończ.".into());
    }
    if let Some(np) = native_provider(owner, provider.as_deref()) {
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
        starting(app, held, capture_id, owner, hold_id);
        return native_dictate::start(app, np, capture_id, owner, held, hold_id).map(|()| capture_id);
    }
    native_dictate::cancel(app);
    let mic = app.state::<Mic>();
    let mut controls = mic.0.lock().unwrap();
    if controls.same_active(held, owner)
        && let Some(cur) = controls.current.as_ref()
        && cur.wake.as_ref().map(|gate| gate.lock().unwrap().phrase().to_string()) == wake_word
    {
        // Re-emit listening=true with the current captureId so a newly mounted
        // chat dictation / Freefall listener binds the active capture immediately.
        listening(app, true, cur.held, Some(cur.id), cur.owner, cur.hold_id);
        return Ok(cur.id);
    }
    if !stt::Stt::has_local_model(app) {
        return Err(stt::Stt::readiness_error(app));
    }
    // A background listener never steals a call/hold, including a start racing its ready event.
    if owner == Some(MicOwner::Wake) && controls.current.as_ref().is_some_and(|s| s.owner != Some(MicOwner::Wake)) {
        return Err("Mikrofon jest teraz używany przez rozmowę lub dyktowanie.".into());
    }
    let (prev, worker) = controls.begin_with_wake(held, owner, wake_word);
    starting(app, held, worker.id, worker.owner, worker.hold_id);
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
    Ok(worker.id)
}

fn stop(app: &AppHandle, held_only: bool) {
    stop_one(app, Which { held_only, ..Which::default() });
}

fn stop_one(app: &AppHandle, which: Which) {
    let _ = native_dictate::stop(app, which);
    let mic = app.state::<Mic>();
    let mut controls = mic.0.lock().unwrap();
    if let Some(session) = controls.take(which) {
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
    if let Some(stt) = app.try_state::<stt::Stt>() {
        stt.clear_last_recording();
    }
    mic::clear_input_format_cache();
    transcription::cancel(app);
    forget_page(app);
}

/// Stops every active capture and terminates local STT/TTS helpers before Desk exits.
pub fn shutdown(app: &AppHandle) {
    cancel(app);
    if let Some(tts) = app.try_state::<tts::Tts>() {
        tts.shutdown();
    }
    if let Some(stt) = app.try_state::<stt::Stt>() {
        stt.shutdown();
    }
}

/// Desk's page has started anew: what the last one was recording is for nobody.
/// A transcription goes on, the new page finds it.
pub fn forget_page(app: &AppHandle) {
    native_dictate::forget(app);
    // The first page may come before the setup has got this far.
    let Some(mic) = app.try_state::<Mic>() else { return };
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
) -> Result<u64, String> {
    let _ = language; // Speech language is set manually in Voice settings (Polish by default), never guessed from audio.
    if let Some(id) = model_id
        && id != TINYASR_MODEL_ID
        && id != TINYASR_EN_MODEL_ID
    {
        return Err(format!("Nieznany model: {id}"));
    }
    let wake_word = if owner == Some(MicOwner::Wake) {
        Some(wake::phrase(wake_word.as_deref())?)
    } else { None };
    start_with_wake_and_provider(&app, false, owner, wake_word, provider)
}

/// Lists local microphone input devices for screen narration source selection.
pub(crate) fn list_input_devices() -> Vec<mic::MicDevice> {
    mic::list_input_devices()
}

pub(crate) fn mic_is_denied() -> bool {
    mic::is_denied()
}

pub(crate) fn stt_readiness(app: &AppHandle) -> (bool, Option<String>) {
    if stt::Stt::has_local_model(app) {
        (true, None)
    } else {
        (false, Some(stt::Stt::readiness_error(app)))
    }
}

/// Starts local TinyASR capture owned by `MicOwner::Narration` (never sent to cloud).
pub(crate) fn start_narration(app: &AppHandle, mic_id: Option<String>) -> Result<u64, String> {
    mic::set_preferred_input(mic_id);
    start_with_wake_and_provider(app, false, Some(MicOwner::Narration), None, None)
}

/// Stops any active `MicOwner::Narration` microphone capture (allowing final VAD flush).
pub(crate) fn stop_narration(app: &AppHandle, cancel: bool) {
    mic::set_preferred_input(None);
    if cancel {
        let Some(mic) = app.try_state::<Mic>() else { return };
        let mut controls = mic.0.lock().unwrap();
        if controls.current.as_ref().is_some_and(|s| s.owner == Some(MicOwner::Narration)) {
            if let Some(session) = controls.cancel_session() {
                listening(app, false, session.held, Some(session.id), session.owner, session.hold_id);
            }
        }
    } else {
        stop_one(app, Which { held_only: false, owner: Some(MicOwner::Narration), capture_id: None });
    }
}

/// Without `owner` and `capture_id` it stops whoever listens.
#[tauri::command]
pub fn voice_stop(app: AppHandle, owner: Option<MicOwner>, capture_id: Option<u64>) {
    stop_one(&app, Which { held_only: false, owner, capture_id });
}

/// The place in the system where the person lets Desk hear them, or chooses the microphone.
#[tauri::command]
pub fn voice_open_mic_settings(sound: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let opened = crate::background::command("/usr/bin/open")
        .arg(if sound {
            "x-apple.systempreferences:com.apple.Sound-Settings.extension"
        } else {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        })
        .spawn();
    #[cfg(target_os = "windows")]
    let opened = crate::background::command("explorer.exe")
        .arg(if sound { "ms-settings:sound" } else { "ms-settings:privacy-microphone" })
        .spawn();
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    return opened.map(|_| ()).map_err(|e| e.to_string());
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = sound;
        Err(tr!("Otwórz ustawienia dźwięku w systemie.", "Open the sound settings of the system.").into())
    }
}

#[test]
fn a_microphone_that_is_refused_or_missing_is_told_apart_from_other_trouble() {
    assert_eq!(trouble("cokolwiek", true), Some("denied"));
    assert_eq!(trouble("Nie można otworzyć mikrofonu: 0x80070005", false), Some("denied"));
    assert_eq!(trouble(mic::NO_MICROPHONE, false), Some("nodevice"));
    assert_eq!(trouble("Mikrofon rozłączony", false), None);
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
fn a_task_for_the_screen_is_heard_by_the_dictation_chosen_in_options() {
    use native_dictate::NativeDictateProvider::Claude;
    assert_eq!(native_provider(Some(MicOwner::Live), Some("claude")), Some(Claude));
    // Without a choice, or with the local model, it stays on this computer.
    assert_eq!(native_provider(Some(MicOwner::Live), Some("local")), None);
    assert_eq!(native_provider(Some(MicOwner::Live), None), None);
    assert_eq!(native_provider(Some(MicOwner::Wake), Some("claude")), None, "the wake word is never sent out");
    assert_eq!(native_provider(Some(MicOwner::Narration), Some("claude")), None, "narration always stays on local TinyASR");
    assert!(MicOwner::Narration.shows_words());
    assert!(!MicOwner::Narration.ends_by_silence());
    assert!(MicOwner::Narration.deaf_to_desk());
}

#[test]
fn a_locked_desk_opens_the_microphone_for_nobody() {
    assert!(refusal(true, false).is_some());
    assert!(refusal(false, true).is_some());
    assert_eq!(refusal(false, false), None);
}

#[test]
fn the_window_learns_that_the_silence_has_ended_a_sentence() {
    assert_eq!(
        over(7, Some(MicOwner::Live)),
        serde_json::json!({ "listening": false, "held": false, "captureId": 7, "owner": "live", "bySilence": true }),
    );
    assert!(MicOwner::Live.ends_by_silence());
    assert!(!MicOwner::Chat.ends_by_silence() && !MicOwner::Hold.ends_by_silence());
}

#[test]
fn desks_own_voice_is_not_a_task_for_the_screen() {
    assert!(MicOwner::Live.deaf_to_desk());
    // Whoever holds the key down wants to be heard over Desk.
    assert!(!MicOwner::Hold.deaf_to_desk());
}

#[test]
fn the_words_of_a_task_for_the_screen_appear_as_they_are_said() {
    assert!(MicOwner::Live.shows_words());
    assert!(!MicOwner::Wake.shows_words(), "what is said around the wake word stays in the core");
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
