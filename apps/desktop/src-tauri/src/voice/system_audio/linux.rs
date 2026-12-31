//! Read an explicitly selected sink monitor, never the default input.
//! Both tools ask the server for mono PCM at the transcription rate.
use super::{Arc, AudioFrame, CaptureGate, RATE, SystemAudioSupport, mpsc};
use crate::background::command;
use rustix::fs::{OFlags, fcntl_getfl, fcntl_setfl};
use std::io::{ErrorKind, Read};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const PACTL: &str = "/usr/bin/pactl";
const PAREC: &str = "/usr/bin/parec";
const WPCTL: &str = "/usr/bin/wpctl";
const PW_RECORD: &str = "/usr/bin/pw-record";

fn installed(tool: &str) -> bool {
    Path::new(tool)
        .metadata()
        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

fn query(tool: &str, args: &[&str]) -> Option<String> {
    let output = crate::within::run(
        command(tool).args(args).env("LC_ALL", "C"),
        Duration::from_secs(1),
    )
    .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

enum Monitor {
    Pulse(String),
    PipeWire { serial: u64, raw_flag: bool },
}

fn pulse_monitor(sink: &str, sources: &str) -> Option<String> {
    let sink = sink.trim();
    if sink.is_empty()
        || !sink
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return None;
    }
    let name = format!("{sink}.monitor");
    sources
        .lines()
        .any(|line| line.split_whitespace().nth(1) == Some(name.as_str()))
        .then_some(name)
}

fn sink_serial(info: &str) -> Option<u64> {
    let property = |name: &str| {
        info.lines().find_map(|line| {
            let (key, value) = line.trim_start_matches([' ', '\t', '*']).split_once('=')?;
            (key.trim() == name).then(|| value.trim().trim_matches('"'))
        })
    };
    if property("media.class")? != "Audio/Sink" {
        return None;
    }
    property("object.serial")?.parse().ok().filter(|n| *n > 0)
}

impl Monitor {
    fn detect() -> Result<Self, &'static str> {
        let pulse = installed(PAREC) && installed(PACTL);
        let pipewire = installed(PW_RECORD) && installed(WPCTL);
        if !pulse && !pipewire {
            return Err(tr!(
                "Zainstaluj pulseaudio-utils (parec i pactl) lub pw-record i wpctl.",
                "Install pulseaudio-utils (parec and pactl) or pw-record and wpctl."
            ));
        }
        if pulse
            && let Some(sink) = query(PACTL, &["get-default-sink"])
            && let Some(sources) = query(PACTL, &["list", "short", "sources"])
            && let Some(name) = pulse_monitor(&sink, &sources)
        {
            return Ok(Self::Pulse(name));
        }
        if pipewire
            && let Some(info) = query(WPCTL, &["inspect", "@DEFAULT_AUDIO_SINK@"])
            && let Some(serial) = sink_serial(&info)
            && let Some(help) = query(PW_RECORD, &["--help"])
        {
            // Older pw-record writes raw PCM to "-" by default. New versions
            // write an AU header unless explicitly asked for raw samples.
            return Ok(Self::PipeWire {
                serial,
                raw_flag: help.contains("--raw"),
            });
        }
        Err(tr!(
            "Brak monitora domyślnego wyjścia. Sprawdź wyjście dźwięku i usługę PipeWire lub PulseAudio.",
            "No default output monitor. Check the audio output and the PipeWire or PulseAudio service."
        ))
    }

    fn recorder(&self) -> Command {
        let mut cmd = match self {
            Self::Pulse(name) => {
                let mut cmd = command(PAREC);
                cmd.arg(format!("--device={name}")).args([
                    "--raw",
                    "--format=s16ne",
                    "--latency-msec=20",
                ]);
                cmd
            }
            Self::PipeWire { serial, raw_flag } => {
                let mut cmd = command(PW_RECORD);
                cmd.arg(format!("--target={serial}"))
                    .args(["--format=s16", "--latency=20ms",
                        r#"--properties={"stream.capture.sink":true,"node.dont-fallback":true,"node.dont-reconnect":true}"#]);
                if *raw_flag {
                    cmd.arg("--raw");
                }
                cmd
            }
        };
        cmd.arg(format!("--rate={RATE}")).arg("--channels=1");
        if matches!(self, Self::PipeWire { .. }) {
            cmd.arg("-");
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        cmd
    }
}

pub(super) fn support_status() -> SystemAudioSupport {
    let monitor = Monitor::detect();
    SystemAudioSupport {
        backend: match &monitor {
            Ok(Monitor::Pulse(_)) => "PulseAudio / PipeWire-Pulse",
            Ok(Monitor::PipeWire { .. }) => "PipeWire",
            Err(_) => "PipeWire / PulseAudio",
        },
        supported: monitor.is_ok(),
        note: monitor.err().unwrap_or(tr!(
            "Monitor domyślnego wyjścia.",
            "Default output monitor."
        )),
    }
}

pub(in crate::voice) struct SystemAudioStream {
    child: Child,
    gate: Arc<CaptureGate>,
    tx: mpsc::SyncSender<AudioFrame<Vec<f32>>>,
    epoch: u64,
    partial: Option<(u8, u64)>,
    last_data: Instant,
}

impl Drop for SystemAudioStream {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl SystemAudioStream {
    pub(in crate::voice) fn start(
        tx: mpsc::SyncSender<AudioFrame<Vec<f32>>>,
        gate: Arc<CaptureGate>,
    ) -> Result<Self, String> {
        let mut cmd = Monitor::detect()?.recorder();
        // The user may have stopped or locked Desk during the bounded probes.
        if gate.is_sealed() {
            return Err(tr!("Nagrywanie zakończone.", "Recording has ended.").into());
        }
        Self::spawn(&mut cmd, tx, gate).map_err(|e| {
            tr!(
                format!("Nie można uruchomić monitora wyjścia audio. {e}"),
                format!("Could not start the audio output monitor. {e}")
            )
        })
    }

    fn spawn(
        cmd: &mut Command,
        tx: mpsc::SyncSender<AudioFrame<Vec<f32>>>,
        gate: Arc<CaptureGate>,
    ) -> std::io::Result<Self> {
        let stream = Self {
            child: cmd.spawn()?,
            epoch: gate.epoch(),
            gate,
            tx,
            partial: None,
            last_data: Instant::now(),
        };
        let pipe = stream.child.stdout.as_ref().expect("piped stdout");
        fcntl_setfl(pipe, fcntl_getfl(pipe)? | OFlags::NONBLOCK)?;
        Ok(stream)
    }

    // The capture loop polls at least every 30 ms. Never block stop or pause
    // on a stalled server. Drain buffered pre-resume audio before admitting data.
    pub(in crate::voice) fn poll_error(&mut self) -> Option<String> {
        let pipe = self.child.stdout.as_mut().expect("piped stdout");
        let epoch = self.gate.epoch();
        let discard = self.epoch != epoch || !self.gate.captures(epoch);
        let mut bytes = [0u8; 8192];
        for _ in 0..16 {
            let offset = usize::from(self.partial.is_some());
            bytes[0] = self.partial.map_or(0, |(byte, _)| byte);
            let n = match pipe.read(&mut bytes[offset..]) {
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    self.epoch = epoch;
                    return (self.last_data.elapsed() > Duration::from_secs(5)).then(|| tr!(
                        "Monitor wyjścia audio nie odpowiada. Sprawdź usługę dźwięku.",
                        "The output monitor is not responding. Check the audio service."
                    ).into());
                }
                Ok(0) | Err(_) => return Some(tr!(
                    "Utracono monitor wyjścia audio. Sprawdź wyjście i uruchom transkrypcję ponownie.",
                    "Audio output monitor lost. Check the output and restart transcription."
                ).into()),
                Ok(n) => n + offset,
            };
            self.last_data = Instant::now();
            // Keep byte alignment across short reads, but never combine a
            // discarded half-sample with one from the resumed session.
            let skip = self.partial.is_some_and(|(_, e)| e != epoch);
            self.partial =
                (n % 2 == 1).then_some((bytes[n - 1], if discard { u64::MAX } else { epoch }));
            if discard {
                continue;
            }
            let mono: Vec<_> = bytes[..n]
                .chunks_exact(2)
                .skip(usize::from(skip))
                .map(|pair| i16::from_ne_bytes([pair[0], pair[1]]) as f32 / 32768.)
                .collect();
            if !mono.is_empty()
                && let Some(frame) = self.gate.frame(epoch, mono)
                && self.tx.try_send(frame).is_err()
            {
                return Some(
                    tr!(
                        "Kolejka dźwięku systemu jest pełna. Przerwano transkrypcję.",
                        "The system audio queue is full. Transcription stopped."
                    )
                    .into(),
                );
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_sink_never_selects_microphone_or_another_monitor() {
        let sources = "1\tmic\tRUNNING\n2\tusb.monitor\tIDLE\n";
        assert_eq!(
            pulse_monitor("usb\n", sources).as_deref(),
            Some("usb.monitor")
        );
        assert!(pulse_monitor("mic", sources).is_none());
        assert!(pulse_monitor("usb\n--device=mic", sources).is_none());
        assert_eq!(
            sink_serial(" * media.class = \"Audio/Sink\"\n object.serial = \"42\""),
            Some(42)
        );
        assert_eq!(
            sink_serial("media.class = \"Audio/Source\"\nobject.serial = 42"),
            None
        );
    }

    #[test]
    fn drop_reaps_recorder_even_when_no_audio_arrives() {
        let (tx, _) = mpsc::sync_channel(1);
        let mut cmd = command("/bin/sleep");
        cmd.arg("60").stdout(Stdio::piped());
        let mut stream = SystemAudioStream::spawn(&mut cmd, tx, Arc::default()).unwrap();
        let pid = stream.child.id();
        assert!(stream.poll_error().is_none());
        drop(stream);
        assert!(!Path::new(&format!("/proc/{pid}")).exists());
    }
}
