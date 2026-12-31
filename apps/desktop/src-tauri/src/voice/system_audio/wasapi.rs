//! cpal 0.17 enables AUDCLNT_STREAMFLAGS_LOOPBACK when build_input_stream
//! receives a render endpoint. Keep ownership on the transcription thread.
#![cfg_attr(not(windows), allow(dead_code))]

use super::{Arc, AudioFrame, CaptureGate, RATE, SystemAudioSupport, mpsc};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, FromSample, SampleFormat, SizedSample, SupportedStreamConfig};
use std::time::Instant;

fn output() -> Result<Device, &'static str> {
    cpal::default_host().default_output_device().ok_or(tr!(
        "Wybierz domyślne wyjście dźwięku w ustawieniach Windows.",
        "Select a default audio output in Windows settings."
    ))
}

fn endpoint() -> Result<(Device, SupportedStreamConfig), &'static str> {
    let device = output()?;
    let format = device.default_output_config().map_err(|_| {
        tr!(
            "Nie można odczytać formatu domyślnego wyjścia dźwięku.",
            "Could not read the default audio output format."
        )
    })?;
    if format.channels() == 0
        || format.sample_rate() == 0
        || !matches!(
            format.sample_format(),
            SampleFormat::F32
                | SampleFormat::I16
                | SampleFormat::I24
                | SampleFormat::I32
                | SampleFormat::I64
                | SampleFormat::U8
        )
    {
        return Err(unsupported());
    }
    Ok((device, format))
}

fn unsupported() -> &'static str {
    tr!(
        "Nieobsługiwany format wyjścia WASAPI.",
        "Unsupported WASAPI output format."
    )
}

pub(super) fn support_status() -> SystemAudioSupport {
    let result = endpoint();
    SystemAudioSupport {
        backend: "WASAPI loopback",
        supported: result.is_ok(),
        note: result
            .err()
            .unwrap_or(tr!("Domyślne wyjście Windows.", "Default Windows output.")),
    }
}

// Average over exact output sample intervals. A callback can end partway
// through an interval, in particular at 44.1 kHz. Never carry it across pause.
#[derive(Default)]
struct Downmix {
    epoch: u64,
    filled: u32,
    sum: f32,
}

impl Downmix {
    fn convert<T: SizedSample>(
        &mut self,
        data: &[T],
        channels: usize,
        rate: u32,
        epoch: u64,
    ) -> Vec<f32>
    where
        f32: FromSample<T>,
    {
        if self.epoch != epoch {
            *self = Self {
                epoch,
                ..Self::default()
            };
        }
        let mut mono =
            Vec::with_capacity(data.len() / channels * RATE as usize / rate as usize + 1);
        for frame in data.chunks_exact(channels) {
            let sample = frame
                .iter()
                .map(|s| {
                    let v = s.to_sample::<f32>();
                    if v.is_finite() { v.clamp(-1., 1.) } else { 0. }
                })
                .sum::<f32>()
                / channels as f32;
            let mut left = RATE;
            while left > 0 {
                let weight = left.min(rate - self.filled);
                self.sum += sample * weight as f32;
                self.filled += weight;
                left -= weight;
                if self.filled == rate {
                    mono.push((self.sum / rate as f32).clamp(-1., 1.));
                    self.sum = 0.;
                    self.filled = 0;
                }
            }
        }
        mono
    }
}

pub(in crate::voice) struct SystemAudioStream {
    // Drop sends Terminate and joins cpal's WASAPI thread. Callbacks never block.
    _stream: cpal::Stream,
    device: Device,
    checked: Instant,
    errors: mpsc::Receiver<String>,
}

impl SystemAudioStream {
    pub(in crate::voice) fn start(
        tx: mpsc::SyncSender<AudioFrame<Vec<f32>>>,
        gate: Arc<CaptureGate>,
    ) -> Result<Self, String> {
        let (device, format) = endpoint()?;
        let config = format.config();
        let channels = config.channels as usize;
        let rate = config.sample_rate;
        let (error, errors) = mpsc::sync_channel(1);
        let overflow = error.clone();
        let mut mixer = Downmix::default();
        let stream = device
            .build_input_stream_raw(
                &config,
                format.sample_format(),
                move |data, _| {
                    let epoch = gate.epoch();
                    if !gate.captures(epoch) {
                        return;
                    }
                    macro_rules! convert {
                        ($ty:ty) => {
                            data.as_slice::<$ty>()
                                .map(|s| mixer.convert(s, channels, rate, epoch))
                        };
                    }
                    let samples = match data.sample_format() {
                        SampleFormat::F32 => convert!(f32),
                        SampleFormat::I16 => convert!(i16),
                        SampleFormat::I24 => convert!(cpal::I24),
                        SampleFormat::I32 => convert!(i32),
                        SampleFormat::I64 => convert!(i64),
                        SampleFormat::U8 => convert!(u8),
                        _ => None,
                    };
                    let Some(samples) = samples else {
                        let _ = overflow.try_send(unsupported().into());
                        return;
                    };
                    if !samples.is_empty()
                        && let Some(frame) = gate.frame(epoch, samples)
                        && tx.try_send(frame).is_err()
                    {
                        let _ = overflow.try_send(
                            tr!(
                                "Kolejka dźwięku systemu jest pełna. Przerwano transkrypcję.",
                                "The system audio queue is full. Transcription stopped."
                            )
                            .into(),
                        );
                    }
                },
                move |e| {
                    let _ = error.try_send(tr!(
                        format!("Utracono wyjście WASAPI. Uruchom transkrypcję ponownie. {e}"),
                        format!("WASAPI output lost. Restart transcription. {e}")
                    ));
                },
                None,
            )
            .map_err(|e| {
                tr!(
                    format!("Nie można otworzyć wyjścia WASAPI. {e}"),
                    format!("Could not open the WASAPI output. {e}")
                )
            })?;
        stream.play().map_err(|e| format!("WASAPI loopback: {e}"))?;
        Ok(Self {
            _stream: stream,
            device,
            checked: Instant::now(),
            errors,
        })
    }

    #[cfg(windows)]
    pub(in crate::voice) fn poll_error(&mut self) -> Option<String> {
        use cpal::platform::DeviceInner::Wasapi;
        match self.errors.try_recv() {
            Ok(error) => return Some(error),
            Err(mpsc::TryRecvError::Disconnected) => {
                return Some(
                    tr!(
                        "Zakończono przechwytywanie WASAPI.",
                        "WASAPI capture ended."
                    )
                    .into(),
                );
            }
            Err(mpsc::TryRecvError::Empty) => {}
        }
        if self.checked.elapsed() >= std::time::Duration::from_secs(1) {
            self.checked = Instant::now();
            let current = match output() {
                Err(e) => return Some(e.into()),
                Ok(device) => device,
            };
            // WASAPI Device equality compares endpoint IDs and frees both COM strings.
            if !matches!((self.device.as_inner(), current.as_inner()), (Wasapi(a), Wasapi(b)) if a == b)
            {
                return Some(
                    tr!(
                        "Zmieniono domyślne wyjście dźwięku. Uruchom transkrypcję ponownie.",
                        "The default audio output changed. Restart transcription."
                    )
                    .into(),
                );
            }
        }
        None
    }
}

#[test]
fn fragmented_stereo_preserves_duration_but_never_leaks_across_pause() {
    let mut mixer = Downmix::default();
    let mut out = Vec::new();
    for frame in [16384i16, 0].repeat(441).chunks(14) {
        out.extend(mixer.convert(frame, 2, 44_100, 0));
    }
    assert_eq!(out.len(), 160);
    assert!(out.iter().all(|v| (*v - 0.25).abs() < 0.0001));
    assert!(mixer.convert(&[1.0f32; 4], 2, 48_000, 0).is_empty());
    assert_eq!(mixer.convert(&[0.0f32; 6], 2, 48_000, 2), vec![0.0]);
}
