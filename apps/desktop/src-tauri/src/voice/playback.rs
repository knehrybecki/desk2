//! PCM playback and output-level metering for cloud live engines and local Reverb.
use cpal::{
    FromSample, SampleFormat, SizedSample, StreamConfig,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use serde::Serialize;
use std::{
    collections::VecDeque,
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc::{self, SyncSender},
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum OutputSource {
    Tts,
    Live,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OutputLevel {
    source: OutputSource,
    stream_id: u32,
    level: Option<f32>,
}

struct MeterFrame {
    at: Instant,
    level: Option<f32>,
}

#[derive(Default)]
struct OutputQueue {
    samples: VecDeque<f32>,
    last_sample_end: Option<Instant>,
}

pub(super) struct Playback {
    queue: Arc<Mutex<OutputQueue>>,
    stream: Option<cpal::Stream>,
    failed: Arc<AtomicBool>,
    reporter: Option<thread::JoinHandle<()>>,
    rate: u32,
}

impl Playback {
    pub(super) fn start(
        app: &AppHandle,
        source: OutputSource,
        stopped: Arc<AtomicBool>,
    ) -> Result<Self, String> {
        let device = cpal::default_host()
            .default_output_device()
            .ok_or("Nie znaleziono głośnika")?;
        let format = device
            .default_output_config()
            .map_err(|e| format!("Brak konfiguracji głośnika: {e}"))?;
        let config: StreamConfig = format.clone().into();
        let queue = Arc::new(Mutex::new(OutputQueue::default()));
        let failed = Arc::new(AtomicBool::new(false));
        let (sender, receiver) = mpsc::sync_channel(64);
        let output = Output {
            queue: queue.clone(),
            stopped: stopped.clone(),
            failed: failed.clone(),
            meter: sender,
        };
        let stream = match format.sample_format() {
            SampleFormat::F32 => output.open::<f32>(&device, &config),
            SampleFormat::I16 => output.open::<i16>(&device, &config),
            SampleFormat::U16 => output.open::<u16>(&device, &config),
            other => return Err(format!("Nieobsługiwany format głośnika: {other}")),
        }?;
        stream.play().map_err(|e| e.to_string())?;

        static NEXT_STREAM_ID: AtomicU32 = AtomicU32::new(1);
        let stream_id = NEXT_STREAM_ID.fetch_add(1, Ordering::Relaxed);
        let app = app.clone();
        let cancelled = stopped.clone();
        let output_failed = failed.clone();
        let reporter = thread::Builder::new()
            .name("voice-output-meter".into())
            .spawn(move || {
                let ended =
                    || cancelled.load(Ordering::Acquire) || output_failed.load(Ordering::Acquire);
                let emit = |level| {
                    let _ = app.emit_to(
                        "main",
                        "voice://output-level",
                        OutputLevel {
                            source,
                            stream_id,
                            level,
                        },
                    );
                };
                let mut playing = false;
                while !ended() {
                    let frame: MeterFrame = match receiver.recv_timeout(Duration::from_millis(20)) {
                        Ok(frame) => frame,
                        Err(mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    };
                    while !ended() && frame.at > Instant::now() {
                        thread::park_timeout(
                            frame
                                .at
                                .saturating_duration_since(Instant::now())
                                .min(Duration::from_millis(10)),
                        );
                    }
                    if !ended() {
                        if frame.level.is_some() || playing {
                            emit(frame.level);
                        }
                        playing = frame.level.is_some();
                    }
                }
                if playing {
                    emit(None);
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            queue,
            stream: Some(stream),
            failed,
            reporter: Some(reporter),
            rate: config.sample_rate,
        })
    }

    pub(super) fn push_pcm16_le(&self, bytes: &[u8], src_rate: u32) {
        let samples = decode_pcm16_le(bytes);
        let samples = resample(&samples, src_rate, self.rate);
        let mut queue = self.queue.lock().unwrap();
        queue.samples.extend(samples);
        // Keep the existing latency bound for streamed speech.
        let excess = queue.samples.len().saturating_sub(self.rate as usize * 8);
        queue.samples.drain(..excess);
    }

    fn wait_until_played(&self, current: impl Fn() -> bool) -> Result<(), String> {
        while current() {
            if self.failed.load(Ordering::Acquire) {
                return Err("Odtwarzanie głosu zostało przerwane przez urządzenie audio".into());
            }
            {
                let queue = self.queue.lock().unwrap();
                if queue.samples.is_empty()
                    && queue
                        .last_sample_end
                        .is_none_or(|end| end <= Instant::now())
                {
                    break;
                }
            }
            thread::sleep(Duration::from_millis(10));
        }
        Ok(())
    }
}

impl Drop for Playback {
    fn drop(&mut self) {
        drop(self.stream.take());
        self.failed.store(true, Ordering::Release);
        if let Some(reporter) = self.reporter.take() {
            reporter.thread().unpark();
            let _ = reporter.join();
        }
    }
}

struct Output {
    queue: Arc<Mutex<OutputQueue>>,
    stopped: Arc<AtomicBool>,
    failed: Arc<AtomicBool>,
    meter: SyncSender<MeterFrame>,
}

impl Output {
    fn open<T>(self, device: &cpal::Device, config: &StreamConfig) -> Result<cpal::Stream, String>
    where
        T: SizedSample + FromSample<f32>,
    {
        let rate = config.sample_rate;
        let channels = usize::from(config.channels);
        let mut meter = Meter::new(rate);
        let failed = self.failed;
        device
            .build_output_stream(
                config,
                move |data: &mut [T], info| {
                    let ts = info.timestamp();
                    let start = Instant::now()
                        + ts.playback.duration_since(&ts.callback).unwrap_or_default();
                    let mut queue = self.queue.lock().unwrap();
                    if self.stopped.load(Ordering::Acquire) {
                        queue.samples.clear();
                    }
                    fill(data, channels, &mut queue, start, &mut meter, |frame| {
                        let _ = self.meter.try_send(frame);
                    });
                },
                move |_| failed.store(true, Ordering::Release),
                None,
            )
            .map_err(|e| e.to_string())
    }
}

struct Meter {
    rate: u32,
    started_at: Instant,
    squares: f32,
    count: u32,
    playing: bool,
}

impl Meter {
    fn new(rate: u32) -> Self {
        Self {
            rate,
            started_at: Instant::now(),
            squares: 0.0,
            count: 0,
            playing: false,
        }
    }

    fn take_level(&mut self) -> MeterFrame {
        let level = (self.squares / self.count as f32).sqrt().clamp(0.0, 1.0);
        self.squares = 0.0;
        self.count = 0;
        MeterFrame {
            at: self.started_at,
            level: Some(level),
        }
    }
}

fn fill<T: FromSample<f32> + Copy>(
    data: &mut [T],
    channels: usize,
    queue: &mut OutputQueue,
    start: Instant,
    meter: &mut Meter,
    mut emit: impl FnMut(MeterFrame),
) {
    let count = queue.samples.len().min(data.len() / channels);
    let rate = meter.rate;
    let at = |frame| start + Duration::from_secs_f64(frame as f64 / f64::from(rate));
    let window = (meter.rate / 50).max(1);
    let (audio, silence) = data.split_at_mut(count * channels);
    for (i, frame) in audio.chunks_exact_mut(channels).enumerate() {
        let sample = queue.samples.pop_front().unwrap();
        frame.fill(T::from_sample_(sample));
        if meter.count == 0 {
            meter.started_at = at(i);
        }
        meter.squares += sample * sample;
        meter.count += 1;
        if meter.count == window {
            emit(meter.take_level());
        }
    }
    if count > 0 {
        queue.last_sample_end = Some(at(count));
        meter.playing = true;
    }
    silence.fill(T::from_sample_(0.0));
    if !silence.is_empty() && meter.playing {
        if meter.count > 0 {
            emit(meter.take_level());
        }
        emit(MeterFrame {
            at: at(count),
            level: None,
        });
        meter.playing = false;
    }
}

pub(super) fn play_samples(
    app: &AppHandle,
    samples: &[f32],
    rate: u32,
    current: impl Fn() -> bool,
) -> Result<(), String> {
    if samples.is_empty() || rate == 0 || !current() {
        return Ok(());
    }
    let player = Playback::start(app, OutputSource::Tts, Arc::default())?;
    let samples = resample(samples, rate, player.rate);
    player.queue.lock().unwrap().samples.extend(samples);
    player.wait_until_played(current)
}

pub(super) fn play_wav(
    app: &AppHandle,
    path: &Path,
    current: impl Fn() -> bool,
) -> Result<(), String> {
    let (samples, rate) = decode_wav(path)?;
    play_samples(app, &samples, rate, current)
}

fn decode_wav(path: &Path) -> Result<(Vec<f32>, u32), String> {
    let mut wav = hound::WavReader::open(path).map_err(|e| e.to_string())?;
    let spec = wav.spec();
    let channels = usize::from(spec.channels);
    if channels == 0 || spec.sample_rate == 0 {
        return Err("Nieprawidłowy format nagrania Reverb".into());
    }
    let samples = match spec.sample_format {
        hound::SampleFormat::Float => wav.samples::<f32>().collect::<Result<Vec<_>, _>>(),
        hound::SampleFormat::Int => {
            let full_scale = 2.0_f32.powi(i32::from(spec.bits_per_sample) - 1);
            wav.samples::<i32>()
                .map(|sample| sample.map(|value| value as f32 / full_scale))
                .collect()
        }
    }
    .map_err(|e| e.to_string())?;
    let mono = samples
        .chunks_exact(channels)
        .map(|frame| {
            let sample = frame.iter().sum::<f32>() / f32::from(spec.channels);
            if sample.is_finite() {
                sample.clamp(-1.0, 1.0)
            } else {
                0.0
            }
        })
        .collect();
    Ok((mono, spec.sample_rate))
}

fn decode_pcm16_le(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(2)
        .map(|pair| f32::from(i16::from_le_bytes([pair[0], pair[1]])) / 32768.0)
        .collect()
}

pub fn resample(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == 0 || to == 0 || input.is_empty() {
        return Vec::new();
    }
    if from == to {
        return input.to_vec();
    }
    let count = input.len() * to as usize / from as usize;
    (0..count)
        .map(|i| {
            let src = i * from as usize / to as usize;
            input[src.min(input.len() - 1)]
        })
        .collect()
}

pub fn f32_to_pcm16_le(samples: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(samples.len() * 2);
    for s in samples {
        let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resample_halves_length_when_rate_halves() {
        let input: Vec<f32> = (0..8).map(|i| i as f32).collect();
        let out = resample(&input, 16_000, 8_000);
        assert_eq!(out.len(), 4);
    }

    #[test]
    fn meters_pcm_at_its_output_time_including_quiet_and_silent_windows() {
        let start = Instant::now();
        let mut meter = Meter::new(100);
        let mut queue = OutputQueue::default();
        let mut levels = Vec::new();
        let mut stereo = [f32::NAN; 14];
        queue.samples.extend([0.0, 0.0, -0.5, 0.5, 0.25, -0.25]);
        fill(&mut stereo, 2, &mut queue, start, &mut meter, |frame| {
            levels.push((frame.at - start, frame.level));
        });
        assert_eq!(
            stereo,
            [
                0.0, 0.0, 0.0, 0.0, -0.5, -0.5, 0.5, 0.5, 0.25, 0.25, -0.25, -0.25, 0.0, 0.0
            ]
        );
        assert_eq!(
            levels,
            [
                (Duration::ZERO, Some(0.0)),
                (Duration::from_millis(20), Some(0.5)),
                (Duration::from_millis(40), Some(0.25)),
                (Duration::from_millis(60), None),
            ]
        );
        assert_eq!(
            queue.last_sample_end,
            Some(start + Duration::from_millis(60))
        );
        fill(&mut stereo, 2, &mut queue, start, &mut meter, |_| {
            panic!("an empty output stream should stay quiet")
        });
    }

    #[test]
    fn partial_window_crosses_callbacks_and_drains_at_the_last_sample() {
        let start = Instant::now();
        let mut meter = Meter::new(100);
        let mut queue = OutputQueue::default();
        let mut levels = Vec::new();
        queue.samples.extend([0.5, -0.5, 0.25]);
        let mut single = [0i16; 1];
        fill(&mut single, 1, &mut queue, start, &mut meter, |_| {
            panic!("the RMS window is still filling")
        });
        assert_eq!(single, [16_384]);
        let mut rest = [0i16; 3];
        fill(
            &mut rest,
            1,
            &mut queue,
            start + Duration::from_millis(10),
            &mut meter,
            |frame| {
                levels.push((frame.at - start, frame.level));
            },
        );
        assert_eq!(rest, [-16_384, 8_192, 0]);
        assert_eq!(
            levels,
            [
                (Duration::ZERO, Some(0.5)),
                (Duration::from_millis(20), Some(0.25)),
                (Duration::from_millis(30), None),
            ]
        );
    }

    #[test]
    fn reverb_wav_and_cloud_pcm_produce_the_same_resampled_audio() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("speech.wav");
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 24_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let frame = [0i16, -8192, 16384, -32768];
        let mut wav = hound::WavWriter::create(&path, spec).unwrap();
        for sample in frame {
            wav.write_sample(sample).unwrap();
        }
        wav.finalize().unwrap();
        let (samples, rate) = decode_wav(&path).unwrap();
        let bytes: Vec<_> = frame.into_iter().flat_map(i16::to_le_bytes).collect();
        assert_eq!(
            resample(&samples, rate, 48_000),
            resample(&decode_pcm16_le(&bytes), 24_000, 48_000)
        );
        assert_eq!(samples, [0.0, -0.25, 0.5, -1.0]);
    }
}
