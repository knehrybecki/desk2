use super::{
    Session,
    playback::output_is_headphones,
    stt::{BargeCheck, BargeFeedback, BargeOutcome, RATE, Stt},
    transcription_flow::{AudioFrame, CaptureGate},
    vad::{Block, N, Vad},
};
use crate::remote_audio::cut_in::{self, CutIn, ECHO_TAIL, Played};
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "macos")]
pub(super) fn is_denied() -> bool {
    use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
    let Some(audio) = (unsafe { AVMediaTypeAudio }) else {
        return false;
    };
    let status = unsafe { AVCaptureDevice::authorizationStatusForMediaType(audio).0 };
    // 1 = Restricted, 2 = Denied. 0 (NotDetermined) and 3 (Authorized) are not denied.
    status == 1 || status == 2
}

#[cfg(not(target_os = "macos"))]
pub(super) fn is_denied() -> bool {
    false
}

#[cfg(target_os = "macos")]
pub(super) fn permission() -> Result<(), String> {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
    let audio = unsafe { AVMediaTypeAudio }.ok_or("Brak obsługi mikrofonu")?;
    let current = unsafe { AVCaptureDevice::authorizationStatusForMediaType(audio).0 };
    if current == 3 {
        return Ok(());
    }
    if !crate::env::running_inside_app_bundle() {
        return Err("W trybie dev bez paczki .app przyznaj dostęp do mikrofonu dla terminala lub uruchom zbudowaną aplikację Desk 2.app.".into());
    }
    let (tx, rx) = mpsc::channel();
    let callback = RcBlock::new(move |granted: Bool| {
        let _ = tx.send(granted.as_bool());
    });
    // SAFETY: the media type is AVFoundation's audio constant. The copied
    // completion block owns the sender and can run on any dispatch queue.
    unsafe {
        AVCaptureDevice::requestAccessForMediaType_completionHandler(audio, &callback);
    }
    if rx.recv_timeout(Duration::from_secs(30)) == Ok(true) {
        Ok(())
    } else {
        Err("Brak dostępu do mikrofonu. Włącz go w ustawieniach prywatności macOS.".into())
    }
}

fn stream<T: SizedSample>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    tx: mpsc::SyncSender<Result<AudioFrame<Block>, String>>,
    gate: Arc<CaptureGate>,
) -> Result<cpal::Stream, String>
where
    f32: FromSample<T>,
{
    let channels = config.channels as usize;
    let mut block = [0.; N];
    let mut i = 0;
    let errors = tx.clone();
    let mut epoch = gate.epoch();
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                let current = gate.epoch();
                if current != epoch {
                    i = 0;
                    epoch = current;
                }
                if !gate.captures(epoch) {
                    i = 0;
                    return;
                }
                for frame in data.chunks_exact(channels) {
                    block[i] =
                        frame.iter().map(|s| s.to_sample::<f32>()).sum::<f32>() / channels as f32;
                    i += 1;
                    if i == N {
                        if let Some(frame) = gate.frame(epoch, block) {
                            let _ = tx.try_send(Ok(frame));
                        }
                        i = 0;
                    }
                }
            },
            move |e| {
                let _ = errors.try_send(Err(format!("Błąd mikrofonu: {e}")));
            },
            None,
        )
        .map_err(|e| format!("Nie można otworzyć mikrofonu: {e}"))
}

/// The interface recognizes it (`trouble` in mod.rs).
pub(super) const NO_MICROPHONE: &str = "Nie znaleziono mikrofonu";
/// A microphone switched off on the headset gives only silence: after this long it counts as started.
const SILENT_START: Duration = Duration::from_millis(1500);
/// Keep the last known input format for 5 minutes so repeated dictations skip `default_input_config()`
/// (which on macOS CoreAudio allocates and discards a throwaway AUHAL unit before opening the stream).
const INPUT_FORMAT_CACHE_TTL: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Debug, PartialEq, Eq)]
struct CachedInputConfig {
    device_key: String,
    sample_format: SampleFormat,
    config: cpal::StreamConfig,
    saved_at: Instant,
}

struct InputFormatCache {
    entry: Mutex<Option<CachedInputConfig>>,
    ttl: Duration,
}

impl InputFormatCache {
    const fn new(ttl: Duration) -> Self {
        Self {
            entry: Mutex::new(None),
            ttl,
        }
    }

    fn get_at(&self, device_key: &str, now: Instant) -> Option<(SampleFormat, cpal::StreamConfig)> {
        let mut guard = self.entry.lock().unwrap_or_else(|e| e.into_inner());
        let cached = guard.as_ref()?;
        if now.saturating_duration_since(cached.saved_at) >= self.ttl {
            *guard = None;
            return None;
        }
        if cached.device_key != device_key {
            return None;
        }
        Some((cached.sample_format, cached.config.clone()))
    }

    fn put_at(
        &self,
        device_key: String,
        sample_format: SampleFormat,
        config: cpal::StreamConfig,
        now: Instant,
    ) {
        *self.entry.lock().unwrap_or_else(|e| e.into_inner()) = Some(CachedInputConfig {
            device_key,
            sample_format,
            config,
            saved_at: now,
        });
    }

    fn clear(&self) {
        *self.entry.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

static INPUT_FORMAT_CACHE: InputFormatCache = InputFormatCache::new(INPUT_FORMAT_CACHE_TTL);
static PREFERRED_INPUT: Mutex<Option<String>> = Mutex::new(None);

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MicDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

pub(crate) fn set_preferred_input(id: Option<String>) {
    let clean = id.and_then(|s| {
        let t = s.trim();
        (!t.is_empty()).then(|| t.to_string())
    });
    *PREFERRED_INPUT.lock().unwrap_or_else(|e| e.into_inner()) = clean;
}

pub(crate) fn list_input_devices() -> Vec<MicDevice> {
    let host = cpal::default_host();
    let default_id = host
        .default_input_device()
        .and_then(|d| d.id().ok().map(|id| id.to_string()));
    let mut out = Vec::new();
    if let Ok(devices) = host.input_devices() {
        for dev in devices {
            let Some(id) = dev.id().ok().map(|i| i.to_string()) else {
                continue;
            };
            let name = dev
                .description()
                .ok()
                .map(|d| d.name().to_string())
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| id.clone());
            let is_default = default_id.as_deref() == Some(id.as_str());
            out.push(MicDevice { id, name, is_default });
        }
    }
    out.sort_by(|a, b| b.is_default.cmp(&a.is_default).then_with(|| a.name.cmp(&b.name)));
    out
}

pub(crate) fn clear_input_format_cache() {
    INPUT_FORMAT_CACHE.clear();
}

fn build_input_stream_for_format(
    device: &cpal::Device,
    sample_format: SampleFormat,
    config: &cpal::StreamConfig,
    tx: mpsc::SyncSender<Result<AudioFrame<Block>, String>>,
    gate: Arc<CaptureGate>,
) -> Result<cpal::Stream, String> {
    match sample_format {
        SampleFormat::F32 => stream::<f32>(device, config, tx, gate),
        SampleFormat::I16 => stream::<i16>(device, config, tx, gate),
        SampleFormat::I32 => stream::<i32>(device, config, tx, gate),
        SampleFormat::U16 => stream::<u16>(device, config, tx, gate),
        f => Err(format!("Nieobsługiwany format mikrofonu: {f}")),
    }
}

fn open_with_cache<S, E, FBuild, FDefault>(
    cache: &InputFormatCache,
    device_key: Option<&str>,
    now: Instant,
    mut build: FBuild,
    default_config: FDefault,
) -> Result<(S, u32), E>
where
    FBuild: FnMut(SampleFormat, &cpal::StreamConfig) -> Result<S, E>,
    FDefault: FnOnce() -> Result<(SampleFormat, cpal::StreamConfig), E>,
{
    if let Some(key) = device_key
        && let Some((sample_format, config)) = cache.get_at(key, now)
    {
        if let Ok(stream) = build(sample_format, &config) {
            return Ok((stream, config.sample_rate));
        }
        cache.clear();
    }
    let (sample_format, config) = default_config()?;
    let rate = config.sample_rate;
    let stream = build(sample_format, &config)?;
    if let Some(key) = device_key {
        cache.put_at(key.to_owned(), sample_format, config, now);
    }
    Ok((stream, rate))
}

pub(super) fn open_input_stream(
    tx: mpsc::SyncSender<Result<AudioFrame<Block>, String>>,
    gate: Arc<CaptureGate>,
) -> Result<(cpal::Stream, u32), String> {
    let host = cpal::default_host();
    let preferred = PREFERRED_INPUT.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let chosen = preferred.as_deref().and_then(|wanted| {
        host.input_devices().ok()?.find(|d| {
            d.id().ok().is_some_and(|id| id.to_string() == wanted)
        })
    });
    let device = chosen
        .or_else(|| host.default_input_device())
        .ok_or(NO_MICROPHONE)?;
    // `device.id()` reads only the host UID (e.g. `kAudioDevicePropertyDeviceUID` on macOS)
    // without creating an AUHAL unit; `device.description()` would probe supported configs.
    let device_key = device.id().ok().map(|id| id.to_string());
    open_with_cache(
        &INPUT_FORMAT_CACHE,
        device_key.as_deref(),
        Instant::now(),
        |sample_format, config| {
            build_input_stream_for_format(
                &device,
                sample_format,
                config,
                tx.clone(),
                Arc::clone(&gate),
            )
        },
        || {
            let format = device
                .default_input_config()
                .map_err(|e| format!("Brak konfiguracji mikrofonu: {e}"))?;
            Ok((format.sample_format(), format.config()))
        },
    )
}

/// Sustained loud 64 ms blocks after initial `CutIn` hush (~192 ms) before permanently
/// cancelling Desk (~448 ms total speech, so brief "mhm" / coughs wait for STT verification
/// while Desk is already hushed within <= 0.3 s).
const TENTATIVE_SUSTAINED_BLOCKS: u8 = 4;
/// Maximum time a tentative hush stays active without speech before resuming Desk playback.
const TENTATIVE_SILENCE_RESUME: Duration = Duration::from_millis(650);
/// Safety timeout while waiting for STT to judge a short tentative utterance ("stop" vs "mhm").
const TENTATIVE_STT_WAIT: Duration = Duration::from_millis(2500);
/// Sustained speech duration (ms) on headphones before confirming barge-in directly.
const HEADPHONES_CONFIRM_MS: usize = 420;

#[derive(Clone, Copy, Debug, PartialEq)]
enum GatePhase {
    Idle,
    Monitoring,
    Tentative {
        detected_at: Instant,
        submitted_at: Option<Instant>,
        lead_ms: u32,
        alike: f32,
        loud_blocks: u8,
    },
    Confirmed {
        alike: f32,
        lead_ms: u32,
    },
}

#[derive(Debug, PartialEq)]
enum GateStep {
    /// Forward block directly to `Vad`.
    Forward,
    /// Desk finished speaking cleanly: seed `Vad` pre-roll with recent audio (preserving speech
    /// started in the final ~450 ms of Desk's speech) and forward the current block.
    SeedAndForward(Vec<Block>),
    /// Desk's own speaker echo — keep buffered for onset recovery, do not feed to `Vad`.
    Suppress,
    /// Human speech detected over Desk: hush speakers immediately (<= 0.3 s) and begin `Vad`
    /// with the full onset buffer (`None` on headphones because `Vad` already heard every block).
    TentativeHush {
        begin_blocks: Option<Vec<Block>>,
        loud: usize,
        lead_ms: u32,
        alike: f32,
    },
    /// Sustained speech confirmed: stop Desk TTS permanently and emit `voice://barge-in`.
    ConfirmBargeIn { lead_ms: u32, alike: f32 },
    /// Short non-speech burst (knock/click) during tentative hush: resume Desk playback.
    ResumeFalseAlarm,
}

/// Desktop barge-in and echo gate shared by `Live`, `Wake`, `Call`, and `Chat`.
///
/// - On headphones (`headphones == true`): zero mic muting; `Vad` receives every block directly
///   while tentative hush / confirmation stops Desk when the user talks.
/// - On loudspeakers (`headphones == false`): uses `CutIn` against `playback.rs`'s real-time
///   `Played` envelope to suppress self-echo while letting the human interrupt in <= 0.3 s with
///   their entire first syllable preserved.
struct DesktopEchoGate {
    rate: u32,
    ear: CutIn,
    cut_in_buf: Vec<f32>,
    raw_kept: VecDeque<Block>,
    raw_cap: usize,
    phase: GatePhase,
    was_speaking: bool,
    speaking_ended_at: Option<Instant>,
}

impl DesktopEchoGate {
    fn new(rate: u32) -> Self {
        let rate_nz = rate.max(1) as usize;
        let raw_cap = (rate_nz * 1500 / (1000 * N)).max(24);
        Self {
            rate,
            ear: CutIn::new(),
            cut_in_buf: Vec::with_capacity(cut_in::N * 2),
            raw_kept: VecDeque::with_capacity(raw_cap),
            raw_cap,
            phase: GatePhase::Idle,
            was_speaking: false,
            speaking_ended_at: None,
        }
    }

    fn apply_feedback(&mut self, outcome: BargeOutcome) {
        match outcome {
            BargeOutcome::Confirmed => {
                self.phase = GatePhase::Idle;
            }
            BargeOutcome::FalseAlarmEcho | BargeOutcome::FalseAlarmNoise => {
                self.ear.nobody(outcome == BargeOutcome::FalseAlarmEcho);
                if matches!(self.phase, GatePhase::Tentative { .. }) {
                    self.phase = if self.was_speaking {
                        GatePhase::Monitoring
                    } else {
                        GatePhase::Idle
                    };
                }
            }
        }
    }

    fn barge_context(&self, feedback: &Arc<BargeFeedback>) -> Option<BargeCheck> {
        match self.phase {
            GatePhase::Tentative { alike, lead_ms, .. } => Some(BargeCheck {
                alike,
                lead_ms,
                tentative: true,
                feedback: Arc::clone(feedback),
            }),
            GatePhase::Confirmed { alike, lead_ms } => Some(BargeCheck {
                alike,
                lead_ms,
                tentative: false,
                feedback: Arc::clone(feedback),
            }),
            _ => None,
        }
    }

    fn on_utterance_submitted(&mut self, now: Instant, still_speaking: bool) {
        match &mut self.phase {
            GatePhase::Confirmed { .. } => {
                self.phase = if still_speaking {
                    GatePhase::Monitoring
                } else {
                    GatePhase::Idle
                };
            }
            GatePhase::Tentative { submitted_at, .. } => {
                *submitted_at = Some(now);
            }
            _ => {}
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn push(
        &mut self,
        block: Block,
        speaking: bool,
        deaf_to_desk: bool,
        headphones: bool,
        played: &Played,
        now: Instant,
        vad_hearing: bool,
        vad_spoken_ms: usize,
    ) -> GateStep {
        if !deaf_to_desk {
            return GateStep::Forward;
        }
        let echo_active = if speaking {
            self.was_speaking = true;
            self.speaking_ended_at = None;
            true
        } else if self.was_speaking {
            self.was_speaking = false;
            self.speaking_ended_at = Some(now);
            true
        } else if self
            .speaking_ended_at
            .is_some_and(|at| now.saturating_duration_since(at) < ECHO_TAIL)
        {
            true
        } else {
            self.speaking_ended_at = None;
            false
        };

        // Headphones: zero acoustic echo, zero mic muting.
        if headphones {
            match self.phase {
                GatePhase::Idle | GatePhase::Monitoring => {
                    self.phase = GatePhase::Idle;
                    if speaking && vad_hearing {
                        self.phase = GatePhase::Tentative {
                            detected_at: now,
                            submitted_at: None,
                            lead_ms: 64,
                            alike: 0.0,
                            loud_blocks: 0,
                        };
                        return GateStep::TentativeHush {
                            begin_blocks: None,
                            loud: 0,
                            lead_ms: 64,
                            alike: 0.0,
                        };
                    }
                    return GateStep::Forward;
                }
                GatePhase::Tentative {
                    detected_at,
                    submitted_at,
                    lead_ms,
                    alike,
                    ..
                } => {
                    if vad_spoken_ms >= HEADPHONES_CONFIRM_MS {
                        self.phase = GatePhase::Confirmed { alike, lead_ms };
                        return GateStep::ConfirmBargeIn { lead_ms, alike };
                    }
                    let timed_out = match submitted_at {
                        Some(at) => now.saturating_duration_since(at) >= TENTATIVE_STT_WAIT,
                        None => {
                            !vad_hearing
                                && now.saturating_duration_since(detected_at)
                                    >= TENTATIVE_SILENCE_RESUME
                        }
                    };
                    if timed_out {
                        self.phase = GatePhase::Idle;
                        return GateStep::ResumeFalseAlarm;
                    }
                    return GateStep::Forward;
                }
                GatePhase::Confirmed { .. } => {
                    if !speaking && !vad_hearing {
                        self.phase = GatePhase::Idle;
                    }
                    return GateStep::Forward;
                }
            }
        }

        // Loudspeakers: keep raw-rate ring buffer + 16 kHz CutIn stream in lockstep.
        if self.raw_kept.len() == self.raw_cap {
            self.raw_kept.pop_front();
        }
        self.raw_kept.push_back(block);
        let resampled = resample(&block, self.rate);
        self.cut_in_buf.extend_from_slice(&resampled);

        let mut blocks_16k: Vec<cut_in::Block> = Vec::new();
        while self.cut_in_buf.len() >= cut_in::N {
            let mut b16 = [0.0f32; cut_in::N];
            b16.copy_from_slice(&self.cut_in_buf[..cut_in::N]);
            self.cut_in_buf.drain(..cut_in::N);
            blocks_16k.push(b16);
        }

        match self.phase {
            GatePhase::Confirmed { .. } => {
                for b16 in &blocks_16k {
                    self.ear.quiet(b16);
                }
                if !echo_active && !vad_hearing {
                    self.phase = GatePhase::Idle;
                }
                GateStep::Forward
            }
            GatePhase::Tentative {
                detected_at,
                submitted_at,
                lead_ms,
                alike,
                mut loud_blocks,
            } => {
                for b16 in &blocks_16k {
                    if self.ear.continues(b16) {
                        loud_blocks = loud_blocks.saturating_add(1);
                    }
                }
                if submitted_at.is_none() && loud_blocks >= TENTATIVE_SUSTAINED_BLOCKS {
                    self.phase = GatePhase::Confirmed { alike, lead_ms };
                    return GateStep::ConfirmBargeIn { lead_ms, alike };
                }
                self.phase = GatePhase::Tentative {
                    detected_at,
                    submitted_at,
                    lead_ms,
                    alike,
                    loud_blocks,
                };
                let timed_out = match submitted_at {
                    Some(at) => now.saturating_duration_since(at) >= TENTATIVE_STT_WAIT,
                    None => {
                        !vad_hearing
                            && now.saturating_duration_since(detected_at)
                                >= TENTATIVE_SILENCE_RESUME
                    }
                };
                if timed_out {
                    self.ear.nobody(false);
                    self.phase = if echo_active {
                        GatePhase::Monitoring
                    } else {
                        GatePhase::Idle
                    };
                    return GateStep::ResumeFalseAlarm;
                }
                GateStep::Forward
            }
            GatePhase::Idle | GatePhase::Monitoring => {
                if echo_active {
                    self.phase = GatePhase::Monitoring;
                    for b16 in blocks_16k {
                        if let Some(found) = self.ear.hear(b16, played, now) {
                            let _ = self.ear.take();
                            let need_ms = (found.lead_ms as usize) + 320;
                            let need_blocks =
                                ((self.rate as usize * need_ms) / (1000 * N)).max(6);
                            let skip = self.raw_kept.len().saturating_sub(need_blocks);
                            let mut begin_blocks: Vec<Block> =
                                self.raw_kept.drain(..).skip(skip).collect();
                            // Exclude the current block because the caller pushes it into `Vad` next.
                            begin_blocks.pop();
                            self.phase = GatePhase::Tentative {
                                detected_at: now,
                                submitted_at: None,
                                lead_ms: found.lead_ms,
                                alike: found.alike,
                                loud_blocks: 0,
                            };
                            return GateStep::TentativeHush {
                                begin_blocks: Some(begin_blocks),
                                loud: 2,
                                lead_ms: found.lead_ms,
                                alike: found.alike,
                            };
                        }
                    }
                    GateStep::Suppress
                } else {
                    for b16 in &blocks_16k {
                        self.ear.quiet(b16);
                    }
                    if self.phase == GatePhase::Monitoring {
                        let _ = self.ear.rest();
                        let keep_blocks = ((self.rate as usize * 550) / (1000 * N)).max(12);
                        let skip = self.raw_kept.len().saturating_sub(keep_blocks);
                        let mut seed: Vec<Block> = self.raw_kept.drain(..).skip(skip).collect();
                        seed.pop();
                        self.phase = GatePhase::Idle;
                        return GateStep::SeedAndForward(seed);
                    }
                    GateStep::Forward
                }
            }
        }
    }
}

pub(super) fn capture(app: &AppHandle, session: &Session) -> Result<(), String> {
    let stt = app.state::<Stt>();
    stt.warm_for(app, session.owner);
    let live = session.owner == Some(super::MicOwner::Live);
    // Let go before anything was recorded: somebody still waits for the sentence.
    let nothing = || match live && !session.cancelled() && !session.displaced() {
        true => stt.submit(app, session, Vec::new(), false, None),
        false => Ok(()),
    };
    #[cfg(target_os = "macos")]
    {
        let asked = Instant::now();
        permission()?;
        // The person was answering macOS, so the key is up by now.
        if live && !session.running() && asked.elapsed() > Duration::from_millis(500) {
            return Err(tr!("Mikrofon jest już włączony. Powiedz to jeszcze raz.", "The microphone is on now. Say it again.").into());
        }
    }
    if !session.running() {
        return nothing();
    }
    let (tx, rx) = mpsc::sync_channel(12);
    let (stream, rate) = open_input_stream(tx, Arc::new(CaptureGate::default()))?;
    if !session.running() {
        return nothing();
    }
    stream
        .play()
        .map_err(|e| format!("Nie udało się uruchomić mikrofonu: {e}"))?;
    if !session.running() {
        return nothing();
    }
    let hears = || super::listening(app, true, session.held, Some(session.id), session.owner, session.hold_id);
    // Whoever holds the key starts to speak when Desk says that it listens, so there it waits for the first sound.
    let mut told = session.owner != Some(super::MicOwner::Hold);
    if told {
        hears();
    }
    let opened = Instant::now();
    let new_vad = || match session.owner {
        Some(super::MicOwner::Hold | super::MicOwner::Narration) => Vad::for_dictation(rate),
        Some(super::MicOwner::Wake) => Vad::for_commands(rate, 480),
        Some(super::MicOwner::Live) => Vad::for_commands(rate, 950),
        _ => Vad::new(rate),
    };
    let mut vad = new_vad();
    let mut gate = DesktopEchoGate::new(rate);
    let feedback = Arc::new(BargeFeedback::default());
    let mut headphones = output_is_headphones();
    let mut prev_speaking = false;
    let mut next_level = Instant::now();
    let mut last_ext_push = Instant::now();
    let tts = app.state::<super::tts::Tts>();
    let played_ref = tts.played();
    let deaf = session.owner.is_some_and(super::MicOwner::deaf_to_desk);

    while session.running() {
        let block = match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(b) => b?.data,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return Err("Mikrofon rozłączony".into()),
        };
        if !session.running() {
            break;
        }
        let now = Instant::now();
        if !told && (block.iter().any(|s| *s != 0.0) || opened.elapsed() > SILENT_START) {
            told = true;
            hears();
        }
        if let Some(outcome) = feedback.take() {
            gate.apply_feedback(outcome);
        }
        let speaking = tts.is_speaking();
        // Refresh headphone detection once at the start of each Desk utterance (0 ms overhead in silence).
        if speaking && !prev_speaking {
            headphones = output_is_headphones();
        }
        prev_speaking = speaking;

        // Fallback OS TTS (`say` / PowerShell / `espeak-ng`) bypasses `playback.rs`, so feed a
        // steady reference envelope while the external process speaks so `CutIn` still adapts gain.
        if speaking
            && !headphones
            && tts.is_external_speaking()
            && now.saturating_duration_since(last_ext_push) >= Duration::from_millis(20)
        {
            last_ext_push = now;
            if let Ok(mut guard) = played_ref.try_lock() {
                guard.push(now + Duration::from_millis(20), Duration::from_millis(20), 0.14);
            }
        }

        let vad_spoken_ms = vad.spoken() * 1000 / (rate.max(1) as usize);
        let step = {
            let played = played_ref.lock().unwrap();
            gate.push(
                block,
                speaking,
                deaf,
                headphones,
                &played,
                now,
                vad.hearing(),
                vad_spoken_ms,
            )
        };

        match step {
            GateStep::Suppress => {
                if session.owner != Some(super::MicOwner::Wake) && now >= next_level {
                    crate::freefall::emit_ui(
                        app,
                        "voice://level",
                        super::vad::Level::silent().event(),
                    );
                    next_level = now + Duration::from_nanos(1_000_000_000 / 15);
                }
                continue;
            }
            GateStep::TentativeHush {
                begin_blocks,
                loud,
                ..
            } => {
                tts.hush(true);
                if let Some(blocks) = begin_blocks {
                    vad.begin(blocks, loud);
                }
            }
            GateStep::ConfirmBargeIn { lead_ms, .. } => {
                tts.stop();
                super::barge_in(app, session, lead_ms, false);
            }
            GateStep::ResumeFalseAlarm => {
                tts.hush(false);
            }
            GateStep::SeedAndForward(seed) => {
                if !vad.hearing() {
                    vad.seed_pre(seed);
                }
            }
            GateStep::Forward => {}
        }

        let before = vad.hearing();
        let (level, speech) = vad.push(block);
        if session.owner == Some(super::MicOwner::Call) {
            match (before, vad.hearing()) {
                (false, true) => crate::remarks::speech_began(app),
                (true, false) => crate::remarks::speech_ended(app, speech.is_some()),
                _ => {}
            }
        }
        if now >= next_level {
            crate::freefall::emit_ui(app, "voice://level", level.event());
            next_level = now + Duration::from_nanos(1_000_000_000 / 15);
        }
        if !session.cancelled() && !session.displaced() {
            let barge = gate.barge_context(&feedback);
            if let Some(audio) = speech {
                gate.on_utterance_submitted(now, tts.is_speaking());
                stt.submit_with_barge(
                    app,
                    session,
                    prepare_stt_audio(&audio, rate),
                    false,
                    None,
                    barge,
                )?;
            } else if let Some(audio) = vad.paused().filter(|_| live) {
                // Probably all of it: recognized now, it is there when the key is let go.
                stt.submit_with_barge(
                    app,
                    session,
                    with_rest(prepare_stt_audio(audio, rate)),
                    true,
                    Some(vad.spoken()),
                    barge,
                )?;
            } else if session.wake.is_none() {
                let partial_audio = if session.owner.is_some_and(super::MicOwner::shows_words) {
                    vad.partial_fast()
                } else {
                    vad.partial()
                };
                if let Some(audio) = partial_audio {
                    stt.submit_with_barge(
                        app,
                        session,
                        prepare_stt_audio(audio, rate),
                        true,
                        None,
                        barge,
                    )?;
                }
            }
        }
    }
    let spoken = vad.spoken();
    let final_barge = gate.barge_context(&feedback);
    // The sentence first: closing the device takes its time, and somebody waits.
    let sent = match vad.finish() {
        _ if session.cancelled() || session.displaced() => Ok(()),
        Some(audio) => {
            let audio = prepare_stt_audio(&audio, rate);
            stt.submit_with_barge(
                app,
                session,
                if live { with_rest(audio) } else { audio },
                false,
                Some(spoken),
                final_barge,
            )
        }
        None if live || session.owner == Some(super::MicOwner::Hold) => {
            stt.submit(app, session, Vec::new(), false, None)
        }
        None => Ok(()),
    };
    drop(stream);
    sent
}

/// Parakeet mishears the last syllable of a recording that is cut right after it ("ciszej" becomes "Tishe").
pub(super) fn with_rest(mut audio: Vec<f32>) -> Vec<f32> {
    audio.resize(audio.len() + RATE as usize * 3 / 10, 0.0);
    audio
}

/// Resample to 16 kHz, remove low-frequency hum/DC offset (high-pass ~80 Hz),
/// and gently normalize quiet laptop microphone audio so Parakeet v3 doesn't
/// misclassify quiet Polish consonants into other European languages.
pub(super) fn prepare_stt_audio(input: &[f32], rate: u32) -> Vec<f32> {
    let mut out = resample(input, rate);
    if out.len() < 4 {
        return out;
    }
    // Single-pole high-pass filter (alpha ≈ 0.97 at 16 kHz -> fc ≈ 78 Hz)
    let mut prev_x = out[0];
    let mut prev_y = 0.0_f32;
    let mut peak = 0.0_f32;
    for s in &mut out {
        let x = *s;
        let y = 0.97 * (prev_y + x - prev_x);
        prev_x = x;
        prev_y = y;
        *s = y;
        let a = y.abs();
        if a > peak {
            peak = a;
        }
    }
    // Gentle AGC for quiet mics (boost up to 6x, target peak 0.72, ignore room noise < 0.008).
    if peak > 0.008 && peak < 0.65 {
        let gain = (0.72 / peak).min(6.0);
        for s in &mut out {
            *s = (*s * gain).clamp(-1.0, 1.0);
        }
    }
    out
}

pub(super) fn resample(input: &[f32], rate: u32) -> Vec<f32> {
    if rate == 0 || input.is_empty() {
        return Vec::new();
    }
    let count = input.len() * RATE as usize / rate as usize;
    let offset = |i: usize| i * rate as usize / RATE as usize;
    (0..count)
        .map(|i| {
            let start = offset(i);
            let end = offset(i + 1).max(start + 1).min(input.len());
            (input[start..end].iter().sum::<f32>() / (end - start) as f32).clamp(-1., 1.)
        })
        .collect()
}

#[test]
fn resampler_length() {
    for rate in [8000, 16000, 44100, 48000] {
        let out = resample(&vec![0.5; rate as usize], rate);
        assert_eq!(out.len(), 16000);
        assert!(out.iter().all(|&x| x == 0.5));
    }
}

#[cfg(test)]
mod input_format_cache_tests {
    use super::*;

    fn sample_config(sample_rate: u32, channels: u16) -> cpal::StreamConfig {
        cpal::StreamConfig {
            channels,
            sample_rate,
            buffer_size: cpal::BufferSize::Default,
        }
    }

    #[test]
    fn hits_for_same_device_within_ttl_and_skips_default_config() {
        let cache = InputFormatCache::new(Duration::from_secs(300));
        let t0 = Instant::now();
        let cfg = sample_config(48_000, 1);

        let mut default_calls = 0usize;
        let (stream1, rate1) = open_with_cache(
            &cache,
            Some("coreaudio:BuiltInMic"),
            t0,
            |fmt, c| Ok::<_, String>((fmt, c.clone())),
            || {
                default_calls += 1;
                Ok((SampleFormat::F32, cfg.clone()))
            },
        )
        .unwrap();
        assert_eq!(default_calls, 1);
        assert_eq!(rate1, 48_000);
        assert_eq!(stream1, (SampleFormat::F32, cfg.clone()));

        let (stream2, rate2) = open_with_cache(
            &cache,
            Some("coreaudio:BuiltInMic"),
            t0 + Duration::from_secs(60),
            |fmt, c| Ok::<_, String>((fmt, c.clone())),
            || {
                default_calls += 1;
                Err("default_input_config should not be called on cache hit".into())
            },
        )
        .unwrap();
        assert_eq!(default_calls, 1);
        assert_eq!(rate2, 48_000);
        assert_eq!(stream2, (SampleFormat::F32, cfg));
    }

    #[test]
    fn misses_when_device_changes_and_updates_entry() {
        let cache = InputFormatCache::new(Duration::from_secs(300));
        let t0 = Instant::now();
        let mic_a = sample_config(48_000, 1);
        let mic_b = sample_config(16_000, 1);

        cache.put_at("coreaudio:MicA".into(), SampleFormat::F32, mic_a, t0);
        assert_eq!(cache.get_at("coreaudio:MicB", t0 + Duration::from_secs(5)), None);

        let mut default_calls = 0usize;
        let (_, rate) = open_with_cache(
            &cache,
            Some("coreaudio:MicB"),
            t0 + Duration::from_secs(5),
            |fmt, c| Ok::<_, String>((fmt, c.clone())),
            || {
                default_calls += 1;
                Ok((SampleFormat::I16, mic_b.clone()))
            },
        )
        .unwrap();
        assert_eq!(default_calls, 1);
        assert_eq!(rate, 16_000);
        assert_eq!(
            cache.get_at("coreaudio:MicB", t0 + Duration::from_secs(10)),
            Some((SampleFormat::I16, mic_b))
        );
    }

    #[test]
    fn expires_after_ttl() {
        let cache = InputFormatCache::new(Duration::from_secs(300));
        let t0 = Instant::now();
        let cfg = sample_config(48_000, 1);

        cache.put_at("coreaudio:BuiltInMic".into(), SampleFormat::F32, cfg.clone(), t0);
        assert_eq!(
            cache.get_at("coreaudio:BuiltInMic", t0 + Duration::from_secs(299)),
            Some((SampleFormat::F32, cfg))
        );
        assert_eq!(
            cache.get_at("coreaudio:BuiltInMic", t0 + Duration::from_secs(300)),
            None
        );
    }

    #[test]
    fn invalidates_on_cached_build_failure_and_falls_back_to_default_config() {
        let cache = InputFormatCache::new(Duration::from_secs(300));
        let t0 = Instant::now();
        let stale_cfg = sample_config(48_000, 2);
        let fresh_cfg = sample_config(16_000, 1);

        cache.put_at(
            "coreaudio:AirPods".into(),
            SampleFormat::F32,
            stale_cfg,
            t0,
        );

        let mut build_attempts = 0usize;
        let mut default_calls = 0usize;
        let (built, rate) = open_with_cache(
            &cache,
            Some("coreaudio:AirPods"),
            t0 + Duration::from_secs(10),
            |fmt, c| {
                build_attempts += 1;
                if c.sample_rate == 48_000 {
                    Err("stale Bluetooth profile".to_string())
                } else {
                    Ok((fmt, c.clone()))
                }
            },
            || {
                default_calls += 1;
                Ok((SampleFormat::I16, fresh_cfg.clone()))
            },
        )
        .unwrap();

        assert_eq!(build_attempts, 2);
        assert_eq!(default_calls, 1);
        assert_eq!(rate, 16_000);
        assert_eq!(built, (SampleFormat::I16, fresh_cfg.clone()));
        assert_eq!(
            cache.get_at("coreaudio:AirPods", t0 + Duration::from_secs(11)),
            Some((SampleFormat::I16, fresh_cfg))
        );
    }

    #[test]
    fn failed_fallback_leaves_cache_cleared_and_manual_clear_empties_entry() {
        let cache = InputFormatCache::new(Duration::from_secs(300));
        let t0 = Instant::now();
        let cfg = sample_config(48_000, 1);

        cache.put_at("coreaudio:Mic".into(), SampleFormat::F32, cfg.clone(), t0);
        let err = open_with_cache::<(), String, _, _>(
            &cache,
            Some("coreaudio:Mic"),
            t0 + Duration::from_secs(1),
            |_, _| Err("device busy".into()),
            || Err("default config failed".into()),
        );
        assert!(err.is_err());
        assert_eq!(cache.get_at("coreaudio:Mic", t0 + Duration::from_secs(2)), None);

        cache.put_at("coreaudio:Mic".into(), SampleFormat::F32, cfg, t0);
        cache.clear();
        assert_eq!(cache.get_at("coreaudio:Mic", t0), None);
    }
}

#[cfg(test)]
mod barge_tests {
    use super::*;
    use crate::remote_audio::cut_in::tests::voice;

    fn rms(x: &[f32]) -> f32 {
        (x.iter().map(|s| s * s).sum::<f32>() / x.len().max(1) as f32).sqrt()
    }

    /// Feeds 20 ms playback frames incrementally (matching `playback.rs`), avoiding overflow of
    /// `Played`'s 2.56 s ring buffer on multi-second clips.
    fn feed_played_until(
        played: &mut Played,
        desk: &[f32],
        start: Instant,
        fed_frames: &mut usize,
        up_to: Instant,
    ) {
        while *fed_frames * 320 < desk.len() {
            let ends = start + Duration::from_millis(20 * (*fed_frames as u64 + 1));
            if ends > up_to {
                break;
            }
            let end_sample = ((*fed_frames + 1) * 320).min(desk.len());
            let frame = &desk[*fed_frames * 320..end_sample];
            played.push(ends, Duration::from_millis(20), rms(frame));
            *fed_frames += 1;
        }
    }

    /// Replaces the old `desktop_mic_stays_deaf_during_tts_and_post_speech_reverb_tail` test:
    /// verifies human barge-in works during Desk's speech across echo gains 0.1..0.6, silences Desk
    /// quickly (~<= 0.3 s), and preserves the first syllable for `Vad`. (Fails on the old deaf gate.)
    #[test]
    fn human_barges_in_over_desk_speech_with_echo_0_1_to_0_6_and_keeps_beginning() {
        let start = Instant::now() + Duration::from_secs(5);
        let delay_samples = (0.040 * RATE as f32) as usize;
        let at_sample = (3.0 * RATE as f32) as usize;

        for echo_gain in [0.10f32, 0.25, 0.40, 0.60] {
            let mut hushes = Vec::new();
            let mut confirmed_count = 0usize;
            let mut kept_ok = 0usize;

            for seed in 1u64..=10 {
                let desk = voice(seed as u32 * 7919, 0.11, 7.0);
                let human = voice(seed as u32 * 131, 0.22, 2.0);
                let mut played = Played::default();
                let mut fed = 0usize;
                let mut gate = DesktopEchoGate::new(RATE);
                let mut vad = Vad::for_commands(RATE, 950);
                let mut hushed_at_ms: Option<f32> = None;
                let mut confirmed = false;
                let mut kept_begin_samples = 0usize;

                for n in 0..(6 * RATE as usize) / N {
                    let now = start + Duration::from_secs_f32(((n + 1) * N) as f32 / RATE as f32);
                    feed_played_until(
                        &mut played,
                        &desk,
                        start,
                        &mut fed,
                        now + Duration::from_millis(20),
                    );
                    let block: Block = std::array::from_fn(|j| {
                        let idx = n * N + j;
                        let e = if hushed_at_ms.is_some() {
                            0.0
                        } else {
                            idx.checked_sub(delay_samples)
                                .and_then(|k| desk.get(k))
                                .copied()
                                .unwrap_or(0.0)
                                * echo_gain
                        };
                        let h = idx
                            .checked_sub(at_sample)
                            .and_then(|k| human.get(k))
                            .copied()
                            .unwrap_or(0.0);
                        e + h
                    });
                    let step = gate.push(
                        block,
                        hushed_at_ms.is_none(),
                        true,
                        false,
                        &played,
                        now,
                        vad.hearing(),
                        vad.spoken() * 1000 / RATE as usize,
                    );
                    match step {
                        GateStep::TentativeHush {
                            begin_blocks, loud, ..
                        } => {
                            let elapsed_ms = ((n + 1) * N) as f32 * 1000.0 / RATE as f32
                                - (at_sample as f32 * 1000.0 / RATE as f32);
                            if elapsed_ms <= 0.0 {
                                // Learning-window false alarm corrected by STT own-echo check.
                                gate.apply_feedback(BargeOutcome::FalseAlarmEcho);
                                continue;
                            }
                            hushed_at_ms = Some(elapsed_ms);
                            if let Some(blocks) = begin_blocks {
                                kept_begin_samples = (blocks.len() + 1) * N;
                                vad.begin(blocks, loud);
                            }
                            let _ = vad.push(block);
                        }
                        GateStep::ConfirmBargeIn { .. } => {
                            confirmed = true;
                            let _ = vad.push(block);
                            break;
                        }
                        GateStep::Forward => {
                            let _ = vad.push(block);
                        }
                        _ => {}
                    }
                }
                if let Some(hush_ms) = hushed_at_ms {
                    hushes.push(hush_ms);
                    let kept_ms = kept_begin_samples as f32 * 1000.0 / RATE as f32;
                    if kept_ms >= hush_ms {
                        kept_ok += 1;
                    }
                }
                if confirmed {
                    confirmed_count += 1;
                }
            }
            assert_eq!(
                hushes.len(),
                10,
                "human barge-in missed at echo={echo_gain}: detected {}/10",
                hushes.len()
            );
            assert!(
                confirmed_count >= 9,
                "sustained human speech must confirm barge-in at echo={echo_gain} ({confirmed_count}/10)"
            );
            assert!(
                kept_ok >= 9,
                "onset buffer must keep first syllable at echo={echo_gain} ({kept_ok}/10)"
            );
            hushes.sort_by(f32::total_cmp);
            let median_ms = hushes[hushes.len() / 2];
            let max_median = if echo_gain <= 0.40 { 300.0 } else { 360.0 };
            assert!(
                median_ms <= max_median,
                "echo={echo_gain}: Desk silenced too slowly (median {median_ms:.0} ms > {max_median:.0} ms)"
            );
        }
    }

    #[test]
    fn pure_desk_echo_without_human_does_not_confirm_barge_in() {
        let desk = voice(303, 0.11, 10.0);
        let start = Instant::now() + Duration::from_secs(5);
        let delay_samples = (0.040 * RATE as f32) as usize;

        for echo_gain in [0.10f32, 0.30, 0.50, 0.60] {
            let mut played = Played::default();
            let mut fed = 0usize;
            let mut gate = DesktopEchoGate::new(RATE);
            let mut tentative = 0usize;
            let mut confirmed = 0usize;
            for n in 0..(9 * RATE as usize) / N {
                let now = start + Duration::from_secs_f32(((n + 1) * N) as f32 / RATE as f32);
                feed_played_until(
                    &mut played,
                    &desk,
                    start,
                    &mut fed,
                    now + Duration::from_millis(20),
                );
                let block: Block = std::array::from_fn(|j| {
                    let idx = n * N + j;
                    idx.checked_sub(delay_samples)
                        .and_then(|k| desk.get(k))
                        .copied()
                        .unwrap_or(0.0)
                        * echo_gain
                });
                match gate.push(block, true, true, false, &played, now, false, 0) {
                    GateStep::TentativeHush { .. } => {
                        tentative += 1;
                        gate.apply_feedback(BargeOutcome::FalseAlarmEcho);
                    }
                    GateStep::ConfirmBargeIn { .. } => confirmed += 1,
                    _ => {}
                }
            }
            assert_eq!(tentative, 0, "echo={echo_gain} falsely hushed Desk");
            assert_eq!(confirmed, 0, "echo={echo_gain} falsely confirmed barge-in");
        }
    }

    /// Speech starting in the final 450 ms of Desk's speech must arrive whole (never wiped by a
    /// post-speech deaf tail or VAD reset). (Fails on the old 450 ms `POST_SPEECH_ECHO_TAIL`.)
    #[test]
    fn utterance_starting_in_last_450ms_of_desk_speech_arrives_whole() {
        let desk_secs = 4.0f32;
        let desk = voice(404, 0.11, desk_secs);
        let human = voice(505, 0.14, 1.2);
        let start = Instant::now() + Duration::from_secs(5);
        let mut played = Played::default();
        let mut fed = 0usize;
        let delay_samples = (0.040 * RATE as f32) as usize;
        // Human starts 250 ms before Desk finishes speaking (inside the last 450 ms).
        let at_sample = ((desk_secs - 0.25) * RATE as f32) as usize;
        let desk_end_sample = (desk_secs * RATE as f32) as usize;

        let mut gate = DesktopEchoGate::new(RATE);
        let mut vad = Vad::for_commands(RATE, 950);
        let mut captured_segment: Option<Vec<f32>> = None;

        for n in 0..(7 * RATE as usize) / N {
            let now = start + Duration::from_secs_f32(((n + 1) * N) as f32 / RATE as f32);
            feed_played_until(
                &mut played,
                &desk,
                start,
                &mut fed,
                now + Duration::from_millis(20),
            );
            let speaking = n * N < desk_end_sample;
            let block: Block = std::array::from_fn(|j| {
                let idx = n * N + j;
                let e = idx
                    .checked_sub(delay_samples)
                    .and_then(|k| desk.get(k))
                    .copied()
                    .unwrap_or(0.0)
                    * 0.25;
                let h = idx
                    .checked_sub(at_sample)
                    .and_then(|k| human.get(k))
                    .copied()
                    .unwrap_or(0.0);
                e + h
            });
            let step = gate.push(
                block,
                speaking,
                true,
                false,
                &played,
                now,
                vad.hearing(),
                vad.spoken() * 1000 / RATE as usize,
            );
            match step {
                GateStep::Suppress => continue,
                GateStep::TentativeHush {
                    begin_blocks, loud, ..
                } => {
                    if let Some(blocks) = begin_blocks {
                        vad.begin(blocks, loud);
                    }
                }
                GateStep::SeedAndForward(seed) => {
                    if !vad.hearing() {
                        vad.seed_pre(seed);
                    }
                }
                _ => {}
            }
            if let (_, Some(seg)) = vad.push(block) {
                captured_segment = Some(seg);
                break;
            }
        }
        let seg = captured_segment.expect("utterance started in last 450 ms of Desk speech was lost");
        assert!(
            seg.len() >= human.len(),
            "captured segment ({}) shorter than full human utterance ({})",
            seg.len(),
            human.len()
        );
    }

    #[test]
    fn headphones_never_suppress_mic_and_single_knock_does_not_barge_in() {
        let start = Instant::now() + Duration::from_secs(5);
        let played = Played::default();
        let mut gate = DesktopEchoGate::new(RATE);
        let mut vad = Vad::for_commands(RATE, 950);

        // Headphones: even during Desk TTS, every block is forwarded with zero suppression.
        let step = gate.push([0.05; N], true, true, true, &played, start, false, 0);
        assert_eq!(step, GateStep::Forward);
        let _ = vad.push([0.05; N]);
        let _ = vad.push([0.05; N]);
        let step2 = gate.push(
            [0.05; N],
            true,
            true,
            true,
            &played,
            start + Duration::from_millis(128),
            vad.hearing(),
            vad.spoken() * 1000 / RATE as usize,
        );
        assert!(matches!(
            step2,
            GateStep::TentativeHush {
                begin_blocks: None,
                ..
            }
        ));

        // Loudspeakers: single-block knock during Desk speech is ignored.
        let mut spk = DesktopEchoGate::new(RATE);
        for n in 0..16 {
            let now = start + Duration::from_millis(64 * (n + 1));
            let blk = if n == 12 { [0.35; N] } else { [0.001; N] };
            let s = spk.push(blk, true, true, false, &played, now, false, 0);
            assert!(
                !matches!(s, GateStep::TentativeHush { .. } | GateStep::ConfirmBargeIn { .. }),
                "single knock at block {n} must not interrupt Desk"
            );
        }
    }
}
