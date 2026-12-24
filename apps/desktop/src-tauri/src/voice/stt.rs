//! One recognizer serves all holds. Keep inference off the realtime callback
//! and the capture thread. Never queue a backlog of speculative transcripts.
use super::{
    MicOwner, Session,
    diarize::{AudioChannel, Embedding},
    capture_error,
    model::{Model, WhisperModel},
    transcription_flow::CaptureDrain,
};
use serde::Serialize;
use sherpa_rs::{
    transducer::{TransducerConfig, TransducerRecognizer},
    whisper::{WhisperConfig, WhisperRecognizer},
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
};
use tauri::{AppHandle, Emitter, Manager};
use unicode_segmentation::UnicodeSegmentation;

pub const RATE: u32 = 16_000;

/// Minimal recognizer abstraction so the chunked transcription pipeline can be
/// unit-tested with fake audio and no downloaded model.
pub(super) trait Recognizer: Send {
    fn transcribe(&mut self, sample_rate: u32, samples: &[f32]) -> String;
}

impl Recognizer for TransducerRecognizer {
    fn transcribe(&mut self, sample_rate: u32, samples: &[f32]) -> String {
        TransducerRecognizer::transcribe(self, sample_rate, samples)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ActiveSttKind {
    WhisperTurbo,
    WhisperSmall,
    Parakeet,
}

enum ActiveRecognizer {
    Whisper(WhisperRecognizer),
    Parakeet(TransducerRecognizer),
}

impl Recognizer for ActiveRecognizer {
    fn transcribe(&mut self, sample_rate: u32, samples: &[f32]) -> String {
        match self {
            Self::Whisper(engine) => engine.transcribe(sample_rate, samples).text,
            Self::Parakeet(engine) => TransducerRecognizer::transcribe(engine, sample_rate, samples),
        }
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
    fn recognize(&self, recognizer: &mut Option<(ActiveSttKind, ActiveRecognizer)>, pause: &mut Pause) {
        if self.stale() {
            return;
        }
        // Somebody waits for the last sentence, also when there is none.
        let awaited = !self.partial && self.session.owner == Some(MicOwner::Live);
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
                if let Err(e) = ensure_recognizer(&self.app, recognizer) {
                    capture_error(&self.app, &self.session, e);
                }
                let Some((kind, engine)) = recognizer else { return };
                if self.stale() {
                    return;
                }
                // Skip mid-utterance partials on CPU-heavy WhisperSmall, and on
                // WhisperTurbo when nobody watches the words appear.
                let watched = self.session.owner.is_some_and(MicOwner::shows_words);
                if self.partial
                    && (*kind == ActiveSttKind::WhisperSmall || (*kind == ActiveSttKind::WhisperTurbo && !watched))
                {
                    return;
                }
                let raw = Recognizer::transcribe(engine, RATE, &self.samples);
                let text = if silence(raw.trim()) { "" } else { raw.trim() };
                // Kept also when the key was let go meanwhile: the last sentence comes next.
                if let (true, Some(spoken)) = (self.partial, self.spoken) {
                    pause.keep(self.session.id, spoken, text);
                }
                text.to_string()
            }
        };
        if self.stale() || (text.is_empty() && !awaited) {
            return;
        }
        let ms = self.samples.len() as u64 * 1000 / RATE as u64;
        publish_session(&self.app, &self.session, &text, self.partial, ms);
        if !self.partial && !matches!(self.session.owner, Some(MicOwner::Chat | MicOwner::Hold)) {
            for command in text.split_sentence_bounds().filter_map(agent_text) {
                super::transcription::on_agent_command(&self.app, command);
            }
        }
    }

    fn stale(&self) -> bool {
        self.session.stale(self.partial)
            || self.app.state::<crate::lock::Lock>().is_locked()
            || (self.session.owner.is_some_and(MicOwner::deaf_to_desk)
                && self.app.state::<super::tts::Tts>().is_speaking())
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
    /// The model is read into memory while the person begins to speak.
    Warm(AppHandle),
    Dictation(DictJob),
    Transcript(TranscriptJob),
}

pub struct Stt {
    queue: mpsc::SyncSender<Job>,
    partial_pending: Arc<AtomicBool>,
    transcript_partial_pending: Arc<AtomicBool>,
}

impl Stt {
    pub fn new() -> Self {
        let (queue, rx) = mpsc::sync_channel::<Job>(12);
        let pending = Arc::new(AtomicBool::new(false));
        let tr_pending = Arc::new(AtomicBool::new(false));
        let partial_pending = pending.clone();
        let transcript_partial_pending = tr_pending.clone();
        thread::Builder::new()
            .name("voice-stt".into())
            .spawn(move || {
                let mut recognizer: Option<(ActiveSttKind, ActiveRecognizer)> = None;
                let mut pause = Pause::default();
                for job in rx {
                    match job {
                        // What goes wrong is told with the first sentence.
                        Job::Warm(app) => drop(ensure_recognizer(&app, &mut recognizer)),
                        Job::Dictation(job) => {
                            job.recognize(&mut recognizer, &mut pause);
                            if job.partial && job.spoken.is_none() {
                                pending.store(false, Ordering::Release);
                            }
                        }
                        Job::Transcript(job) => {
                            let mut recognized = None;
                            let locked = job.app.state::<crate::lock::Lock>().is_locked();
                            if !locked
                                && !super::transcription::is_cancelled(&job.app, &job.session_id)
                            {
                                if let Err(e) = ensure_recognizer(&job.app, &mut recognizer) {
                                    super::transcription::report_error(&job.app, &e);
                                }
                                if let Some((_, engine)) = &mut recognizer
                                    && !job.app.state::<crate::lock::Lock>().is_locked()
                                    && !super::transcription::is_cancelled(
                                        &job.app,
                                        &job.session_id,
                                    )
                                {
                                    let raw = Recognizer::transcribe(engine, RATE, &job.samples);
                                    let text = raw.trim();
                                    if !silence(text) {
                                        recognized = Some(text.to_string());
                                    }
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
                    }
                }
            })
            .expect("voice-stt thread");
        Self {
            queue,
            partial_pending,
            transcript_partial_pending,
        }
    }

    /// Nothing happens when the model is in memory already.
    pub(super) fn warm(&self, app: &AppHandle) {
        let _ = self.queue.try_send(Job::Warm(app.clone()));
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

fn ensure_recognizer(
    app: &AppHandle,
    current: &mut Option<(ActiveSttKind, ActiveRecognizer)>,
) -> Result<(), String> {
    let whisper = app.state::<WhisperModel>();
    let parakeet = app.state::<Model>();
    let preferred = if whisper.turbo_installed() {
        Some(ActiveSttKind::WhisperTurbo)
    } else if whisper.legacy_small_paths().is_some() {
        Some(ActiveSttKind::WhisperSmall)
    } else if parakeet.installed() {
        Some(ActiveSttKind::Parakeet)
    } else {
        None
    };
    if let (Some((loaded_kind, _)), Some(want)) = (current.as_ref(), preferred)
        && *loaded_kind == want
    {
        return Ok(());
    }
    match preferred {
        Some(ActiveSttKind::WhisperTurbo) => {
            let engine = sherpa_whisper(&whisper)?;
            *current = Some((ActiveSttKind::WhisperTurbo, ActiveRecognizer::Whisper(engine)));
            Ok(())
        }
        Some(ActiveSttKind::WhisperSmall) => {
            let paths = whisper
                .legacy_small_paths()
                .ok_or_else(|| "Brak plików Whisper Small PL".to_string())?;
            let engine = sherpa_whisper_paths(paths, "Whisper Small PL")?;
            *current = Some((ActiveSttKind::WhisperSmall, ActiveRecognizer::Whisper(engine)));
            Ok(())
        }
        Some(ActiveSttKind::Parakeet) => {
            let engine = sherpa(&parakeet)?;
            *current = Some((ActiveSttKind::Parakeet, ActiveRecognizer::Parakeet(engine)));
            Ok(())
        }
        None => {
            *current = None;
            Err(tr!(
                "Pobierz model mowy (Whisper Large-v3-Turbo PL lub Parakeet)",
                "Download a speech model (Whisper Large-v3-Turbo PL or Parakeet)"
            )
            .into())
        }
    }
}

fn sherpa_whisper(model: &WhisperModel) -> Result<WhisperRecognizer, String> {
    if !model.ready() {
        return Err(tr!(
            "Pobierz ponownie model Whisper Large-v3-Turbo PL",
            "Download Whisper Large-v3-Turbo PL again"
        )
        .into());
    }
    sherpa_whisper_paths(model.paths(), "Whisper Large-v3-Turbo PL")
}

fn sherpa_whisper_paths(
    [encoder, decoder, tokens]: [String; 3],
    label: &str,
) -> Result<WhisperRecognizer, String> {
    let threads = std::thread::available_parallelism()
        .map(|n| (n.get() as i32).clamp(4, 8))
        .unwrap_or(6);
    WhisperRecognizer::new(WhisperConfig {
        encoder,
        decoder,
        tokens,
        language: "pl".into(),
        tail_paddings: Some(150),
        provider: Some("cpu".into()),
        num_threads: Some(threads),
        ..Default::default()
    })
    .map_err(|e| format!("Nie udało się wczytać {label}: {e}"))
}

fn sherpa(model: &Model) -> Result<TransducerRecognizer, String> {
    if !model.ready() {
        return Err(tr!("Pobierz ponownie model Parakeet", "Download Parakeet again").into());
    }
    let [encoder, decoder, joiner, tokens] = model.paths();
    TransducerRecognizer::new(TransducerConfig {
        encoder,
        decoder,
        joiner,
        tokens,
        sample_rate: RATE as i32,
        feature_dim: 128,
        model_type: "nemo_transducer".into(),
        decoding_method: "greedy_search".into(),
        provider: Some("cpu".into()),
        num_threads: 4,
        ..Default::default()
    })
    .map_err(|e| format!("Nie udało się wczytać Parakeet: {e}"))
}

/// protocol `VoicePartialEvent`. Parakeet v3 doesn't report a language.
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

fn publish_session<R: tauri::Runtime>(app: &AppHandle<R>, session: &Session, text: &str, partial: bool, ms: u64) {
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
    publish(app, text, partial, ms, Some(session.id), session.owner, session.hold_id);
}

fn publish<R: tauri::Runtime>(
    app: &AppHandle<R>,
    text: &str,
    partial: bool,
    duration_ms: u64,
    capture_id: Option<u64>,
    owner: Option<MicOwner>,
    hold_id: Option<u64>,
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
        },
    );
    // The main webview owns agent selection and permissions. Only this
    // separate event is an agent request. A transcript alone is dictation.
    // A single VAD segment may contain several unrelated sentences.
    // Pure dictation (chat mic or global Fn / ⌥⇧D hold) NEVER triggers wake/agent commands
    // or voice replies — it only transcribes text for the user.
    if matches!(owner, Some(super::MicOwner::Chat | super::MicOwner::Hold)) {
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

const SILENCE: &[&str] = &[
    "dziękuję",
    "dziękujemy",
    "dzięki za obejrzenie",
    "dziękuję za obejrzenie",
    "dziękujemy za obejrzenie",
    "dzięki za oglądanie",
    "dziękuję za oglądanie",
    "dziękujemy za oglądanie",
    "dziękuję za uwagę",
    "dziękujemy za uwagę",
    "napisy stworzone przez społeczność amara.org",
    "napisy stworzone przez społeczność amara org",
    "napisy by społeczność amara.org",
    "subtitles by the amara.org community",
    "thank you",
    "thanks for watching",
    "thank you for watching",
    "muzyka",
    "oklaski",
];

pub(super) fn silence(text: &str) -> bool {
    let words = text
        .trim_matches(|c: char| !c.is_alphanumeric())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    words.is_empty() || SILENCE.contains(&words.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Opt-in smoke: an authorized fixture recording and a separate local model, never a microphone.
    #[test]
    #[ignore = "requires DESK_WAKE_TEST_SUPPORT and DESK_WAKE_TEST_WAV fixture paths"]
    fn recorded_wake_audio_is_recognized_locally_before_command_delivery() {
        use super::super::{mic, vad::{N, Vad}, wake::{WakeGate, phrase}};
        use std::{fs, path::PathBuf, time::Duration};
        let support = PathBuf::from(std::env::var_os("DESK_WAKE_TEST_SUPPORT").expect("fixture support directory"));
        let wav = fs::read(std::env::var_os("DESK_WAKE_TEST_WAV").expect("fixture WAV")).unwrap();
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        let mut rate = 0;
        let mut channels = 0;
        let mut pcm = None;
        let mut offset = 12;
        while offset + 8 <= wav.len() {
            let size = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().unwrap()) as usize;
            let data = &wav[offset + 8..offset + 8 + size];
            if &wav[offset..offset + 4] == b"fmt " {
                assert_eq!(u16::from_le_bytes(data[..2].try_into().unwrap()), 1, "PCM fixture");
                channels = u16::from_le_bytes(data[2..4].try_into().unwrap());
                rate = u32::from_le_bytes(data[4..8].try_into().unwrap());
                assert_eq!(u16::from_le_bytes(data[14..16].try_into().unwrap()), 16);
            } else if &wav[offset..offset + 4] == b"data" { pcm = Some(data); }
            offset += 8 + size + size % 2;
        }
        assert!(rate >= 8_000 && channels > 0);
        let samples: Vec<f32> = pcm.unwrap().chunks_exact(channels as usize * 2).map(|frame| {
            frame.chunks_exact(2).map(|sample| i16::from_le_bytes([sample[0], sample[1]]) as f32 / 32768.).sum::<f32>() / channels as f32
        }).collect();
        let mut audio = vec![0.; RATE as usize / 2];
        audio.extend(mic::resample(&samples, rate));
        audio.extend(vec![0.; RATE as usize]);
        let mut engine = sherpa(&Model::new(&support)).unwrap();
        let mut vad = Vad::new(RATE);
        let mut gate = WakeGate::new(phrase(None).unwrap());
        let mut commands = Vec::new();
        for (index, chunk) in audio.chunks(N).enumerate() {
            let mut block = [0.; N];
            block[..chunk.len()].copy_from_slice(chunk);
            if let Some(segment) = vad.push(block).1 {
                let text = engine.transcribe(RATE, &segment);
                println!("Fixture transcript: {text}");
                if let Some(command) = gate.accept(&text, Duration::from_millis(index as u64 * N as u64 * 1000 / RATE as u64)) {
                    commands.push(command);
                }
            }
        }
        assert_eq!(commands.len(), 1, "exactly one wake-gated command");
        assert!(commands[0].to_lowercase().starts_with("otwórz ustawienia"), "{commands:?}");
    }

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
        publish_session(app.handle(), &session, "Prywatna rozmowa", false, 1500);
        publish_session(app.handle(), &session, "Hej desk, otwórz konta", true, 1500);
        publish_session(app.handle(), &session, "Hej desk, otwórz konta", false, 1500);
        controls.stop_session(false);
        publish_session(app.handle(), &session, "Hej desk, zablokuj", false, 1500);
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
        publish(app.handle(), "Desk, otwórz", true, 0, None, None, None);
        publish(app.handle(), "Zamknij okno.", false, 0, None, None, None);
        publish(app.handle(), raw, false, 0, None, None, None);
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
        publish_session(app.handle(), &session, "", false, 0);
        let heard = rx.try_iter().collect::<Vec<_>>();
        assert_eq!(heard.len(), 1);
        assert_eq!((&heard[0]["text"], &heard[0]["owner"]), (&"".into(), &"live".into()));
    }

    #[test]
    fn silence_only() {
        for phrase in
            SILENCE
                .iter()
                .copied()
                .chain(["…?!", "", "Dziękuję.", "DZIĘKI za   obejrzenie!"])
        {
            assert!(silence(phrase));
        }
        assert!(!silence("Dziękuję. Otwórz Notatki."));
        assert!(!silence("wyślij!"));
    }

    /// What the local models hear of short commands read by synthesizers.
    /// `QUICK_WAVS`: a folder of 16 kHz mono WAV files; `QUICK_MODELS`: a Desk
    /// support folder that has the models (read only). Heard by nobody's microphone.
    #[test]
    #[ignore = "a trial by hand: needs downloaded models and WAV files"]
    fn trial_short_commands() {
        use super::super::mic;
        let support = std::path::PathBuf::from(std::env::var("QUICK_MODELS").expect("QUICK_MODELS"));
        let mut files: Vec<_> = std::fs::read_dir(std::env::var("QUICK_WAVS").expect("QUICK_WAVS"))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "wav"))
            .collect();
        files.sort();
        let samples = |path: &std::path::Path| {
            let wav = std::fs::read(path).unwrap();
            let data = wav.windows(4).position(|w| w == b"data").expect("data chunk") + 8;
            // The key is down a moment before and after the words.
            let quiet = std::iter::repeat_n(0.0, RATE as usize / 4);
            let said = wav[data..].chunks_exact(2).map(|b| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32768.0);
            quiet.clone().chain(said).chain(quiet).collect::<Vec<f32>>()
        };
        let which = std::env::var("QUICK_ENGINE").unwrap_or_else(|_| "parakeet".into());
        let memory = || {
            let pid = std::process::id().to_string();
            let out = std::process::Command::new("ps").args(["-o", "rss=", "-p", &pid]).output().unwrap();
            String::from_utf8_lossy(&out.stdout).trim().parse::<u64>().unwrap() / 1024
        };
        let (before, began) = (memory(), std::time::Instant::now());
        let mut engine: Box<dyn FnMut(&[f32]) -> String> = if which == "whisper" {
            let mut rec = sherpa_whisper(&WhisperModel::new(&support)).expect("whisper");
            Box::new(move |s| rec.transcribe(RATE, s).text)
        } else {
            let [encoder, decoder, joiner, tokens] = Model::new(&support).paths();
            let hints = std::env::var("QUICK_HINTS").unwrap_or_default();
            let mut rec = TransducerRecognizer::new(TransducerConfig {
                encoder,
                decoder,
                joiner,
                tokens,
                sample_rate: RATE as i32,
                feature_dim: 128,
                model_type: "nemo_transducer".into(),
                decoding_method: if hints.is_empty() { "greedy_search" } else { "modified_beam_search" }.into(),
                hotwords_score: if hints.is_empty() { 0.0 } else { 2.0 },
                hotwords_file: hints,
                provider: Some("cpu".into()),
                num_threads: 4,
                ..Default::default()
            })
            .expect("parakeet");
            Box::new(move |s| rec.transcribe(RATE, s))
        };
        eprintln!("model read in {} ms, memory {before} -> {} MB", began.elapsed().as_millis(), memory());
        let mut same = 0;
        for path in &files {
            let audio = samples(path);
            let began = std::time::Instant::now();
            let text = engine(&audio);
            let whole = began.elapsed().as_millis();
            // The same through the gate, with the key held 300 ms after the last word.
            let mut vad = super::super::vad::Vad::new(RATE);
            let (mut early, mut took) = (None, 0);
            let tail = std::iter::repeat_n(0.0, RATE as usize * 3 / 10);
            let all: Vec<f32> = audio.iter().copied().chain(tail).collect();
            for block in all.chunks_exact(super::super::vad::N) {
                vad.push(block.try_into().unwrap());
                if let Some(audio) = vad.paused() {
                    let audio = mic::with_rest(mic::prepare_stt_audio(audio, RATE));
                    let began = std::time::Instant::now();
                    early = Some((vad.spoken(), engine(&audio)));
                    took = began.elapsed().as_millis();
                }
            }
            let spoken = vad.spoken();
            let last = vad.finish().map(|audio| engine(&mic::with_rest(mic::prepare_stt_audio(&audio, RATE))));
            let ready = early.as_ref().is_some_and(|(heard, _)| *heard == spoken);
            same += usize::from(ready && early.as_ref().map(|(_, text)| text) == last.as_ref());
            eprintln!(
                "{which}\t{}\t{whole}ms\t{text:?}\tin the pause {took}ms, ready {ready}: {:?}\tat the end: {last:?}",
                path.file_stem().unwrap().to_string_lossy(),
                early.map(|(_, text)| text),
            );
        }
        eprintln!("known before the key is let go, the same words: {same} of {}, memory {} MB", files.len(), memory());
    }

    #[test]
    #[ignore = "requires downloaded local Whisper Small PL + Piper PL models in desk-dev"]
    fn live_smoke_piper_to_whisper_polish() {
        use sherpa_rs::{
            OnnxConfig,
            tts::{CommonTtsConfig, VitsTts, VitsTtsConfig},
        };
        let home = dirs::home_dir().unwrap();
        let support = home.join("Library/Application Support/desk-dev");
        let piper = super::super::tts::PiperModel::new(&support);
        assert!(piper.ready(), "Piper PL not ready");
        let (model, tokens, data_dir) = piper.paths();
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
        let audio = tts.create("Cześć, otwórz mój projekt.", 0, 1.0).expect("piper create");
        eprintln!(
            "PIPER OK: rate={} samples={} peak={}",
            audio.sample_rate,
            audio.samples.len(),
            audio.samples.iter().map(|s| s.abs()).fold(0.0_f32, f32::max)
        );
        assert!(!audio.samples.is_empty());

        let samples_16k = super::super::mic::resample(&audio.samples, audio.sample_rate);
        let whisper = WhisperModel::new(&support);
        assert!(whisper.ready(), "Whisper Small PL not ready");
        let mut rec = sherpa_whisper(&whisper).expect("whisper load");
        let res = rec.transcribe(RATE, &samples_16k);
        eprintln!("WHISPER OK: text={:?}", res.text);
        assert!(!res.text.trim().is_empty(), "Whisper returned empty text!");
    }
}
