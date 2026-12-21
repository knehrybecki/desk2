use super::{
    Session,
    stt::{RATE, Stt},
    transcription_flow::{AudioFrame, CaptureGate},
    vad::{Block, N, Vad},
};
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::{
    sync::{Arc, mpsc},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(target_os = "macos")]
pub(super) fn permission() -> Result<(), String> {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
    let (tx, rx) = mpsc::channel();
    let callback = RcBlock::new(move |granted: Bool| {
        let _ = tx.send(granted.as_bool());
    });
    // SAFETY: the media type is AVFoundation's audio constant. The copied
    // completion block owns the sender and can run on any dispatch queue.
    unsafe {
        let audio = AVMediaTypeAudio.ok_or("Brak obsługi mikrofonu")?;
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

pub(super) fn open_input_stream(
    tx: mpsc::SyncSender<Result<AudioFrame<Block>, String>>,
    gate: Arc<CaptureGate>,
) -> Result<(cpal::Stream, u32), String> {
    let device = cpal::default_host()
        .default_input_device()
        .ok_or("Nie znaleziono mikrofonu")?;
    let format = device
        .default_input_config()
        .map_err(|e| format!("Brak konfiguracji mikrofonu: {e}"))?;
    let config = format.config();
    let rate = config.sample_rate;
    let stream = match format.sample_format() {
        SampleFormat::F32 => stream::<f32>(&device, &config, tx, gate),
        SampleFormat::I16 => stream::<i16>(&device, &config, tx, gate),
        SampleFormat::I32 => stream::<i32>(&device, &config, tx, gate),
        SampleFormat::U16 => stream::<u16>(&device, &config, tx, gate),
        f => Err(format!("Nieobsługiwany format mikrofonu: {f}")),
    }?;
    Ok((stream, rate))
}

pub(super) fn capture(app: &AppHandle, session: &Session) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    permission()?;
    if !session.running() {
        return Ok(());
    }
    let (tx, rx) = mpsc::sync_channel(12);
    let (stream, rate) = open_input_stream(tx, Arc::new(CaptureGate::default()))?;
    if !session.running() {
        return Ok(());
    }
    stream
        .play()
        .map_err(|e| format!("Nie udało się uruchomić mikrofonu: {e}"))?;
    if !session.running() { return Ok(()); }
    super::listening(app, true, session.held, Some(session.id), session.owner, session.hold_id);
    let mut vad = Vad::new(rate);
    let stt = app.state::<Stt>();
    let mut next_level = Instant::now();
    while session.running() {
        let block = match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(b) => b?.data,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return Err("Mikrofon rozłączony".into()),
        };
        if !session.running() {
            break;
        }
        if session.owner == Some(super::MicOwner::Wake) && app.state::<super::tts::Tts>().is_speaking() {
            // Drop loudspeaker echo and reset the split-utterance wake window.
            vad = Vad::new(rate);
            if let Some(gate) = &session.wake { gate.lock().unwrap().reset(); }
            continue;
        }
        let (level, speech) = vad.push(block);
        let now = Instant::now();
        if now >= next_level {
            let _ = app.emit_to("main", "voice://level", level.event());
            next_level = now + Duration::from_nanos(1_000_000_000 / 15);
        }
        if !session.cancelled() && !session.displaced() {
            if let Some(audio) = speech {
                stt.submit(app, session, resample(&audio, rate), false)?;
            } else if session.wake.is_none() && let Some(audio) = vad.partial() {
                stt.submit(app, session, resample(audio, rate), true)?;
            }
        }
    }
    drop(stream);
    if !session.cancelled()
        && !session.displaced()
        && let Some(audio) = vad.finish()
    {
        stt.submit(app, session, resample(&audio, rate), false)?;
    }
    Ok(())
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
