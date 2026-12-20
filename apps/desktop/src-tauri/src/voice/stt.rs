//! One recognizer serves all holds. Keep inference off the realtime callback
//! and the capture thread. Never queue a backlog of speculative transcripts.
use super::{MicOwner, Session, error, model::Model};
use serde::Serialize;
use sherpa_rs::transducer::{TransducerConfig, TransducerRecognizer};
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

struct Job {
    app: AppHandle,
    session: Session,
    samples: Vec<f32>,
    partial: bool,
}

impl Job {
    fn stale(&self) -> bool {
        self.session.cancelled()
            || self.session.displaced()
            || (self.partial && !self.session.running())
            || self.app.state::<crate::lock::Lock>().is_locked()
    }
}

pub struct Stt {
    queue: mpsc::SyncSender<Job>,
    partial_pending: Arc<AtomicBool>,
}

impl Stt {
    pub fn new() -> Self {
        let (queue, rx) = mpsc::sync_channel::<Job>(3);
        let pending = Arc::new(AtomicBool::new(false));
        let partial_pending = pending.clone();
        thread::spawn(move || {
            let mut recognizer = None;
            for job in rx {
                if !job.stale() {
                    if recognizer.is_none() {
                        match sherpa(&job.app.state::<Model>()) {
                            Ok(engine) => recognizer = Some(engine),
                            Err(e) => error(&job.app, e),
                        }
                    }
                    if let Some(engine) = &mut recognizer
                        && !job.stale()
                    {
                        let raw = engine.transcribe(RATE, &job.samples);
                        let text = raw.trim();
                        if !job.stale() && !silence(text) {
                            let ms = job.samples.len() as u64 * 1000 / RATE as u64;
                            publish(
                                &job.app,
                                text,
                                job.partial,
                                ms,
                                Some(job.session.id),
                                job.session.owner,
                                job.session.hold_id,
                            );
                        }
                    }
                }
                if job.partial {
                    pending.store(false, Ordering::Release);
                }
            }
        });
        Self {
            queue,
            partial_pending,
        }
    }

    pub(super) fn submit(
        &self,
        app: &AppHandle,
        session: &Session,
        samples: Vec<f32>,
        partial: bool,
    ) -> Result<(), String> {
        if partial && self.partial_pending.swap(true, Ordering::AcqRel) {
            return Ok(());
        }
        let job = Job {
            app: app.clone(),
            session: session.clone(),
            samples,
            partial,
        };
        if let Err(e) = self.queue.try_send(job) {
            if partial {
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
        let _ = app.emit_to(
            "main",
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
    let _ = app.emit_to(
        "main",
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
    for text in text.split_sentence_bounds().filter_map(agent_text) {
        let _ = app.emit_to("main", "voice://agent", Transcript { text });
    }
}

fn agent_text(raw: &str) -> Option<&str> {
    let (wake, rest) = raw.trim().split_at_checked(4)?;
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

fn silence(text: &str) -> bool {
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
            "Hej desk, wyślij",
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
        assert_eq!(partial, serde_json::json!({ "text": "a", "language": null }));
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
}
