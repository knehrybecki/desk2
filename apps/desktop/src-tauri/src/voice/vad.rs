//! The prototype's audio gate. Keep the onset, and use hysteresis so quieter
//! syllables don't end an utterance once we have started recording it.
use serde::Serialize;
use std::collections::VecDeque;

pub const N: usize = 1024;
pub type Block = [f32; N];
const PRE_ROLL: usize = 24;
/// Target pre-roll duration so slow/quiet command onsets are never clipped even at 48-96 kHz.
const PRE_ROLL_MS: usize = 900;
const DEFAULT_SILENCE_MS: usize = 950;
/// What the local models take at once.
const MAX_SECS: usize = 14;
const MIN_SPEECH_MS: usize = 300;
/// Longer than the quiet inside a word ("ść", "pt"), shorter than it takes to let a key go.
const PAUSE_MS: usize = 200;

fn pre_roll_blocks(rate: usize) -> usize {
    (rate.saturating_mul(PRE_ROLL_MS) / (1000 * N)).max(PRE_ROLL)
}

#[derive(Clone, Copy)]
pub struct Level {
    rms: f32,
    // Only the tests look at the adaptive gate.
    #[cfg_attr(not(test), allow(dead_code))]
    floor: f32,
    #[cfg_attr(not(test), allow(dead_code))]
    thr: f32,
}

/// protocol `VoiceLevelEvent`, emitted on `voice://level`.
#[derive(Clone, Serialize)]
pub struct LevelEvent {
    /// Normalized 0..1 for the orb.
    level: f32,
    rms: f32,
    muted: bool,
}

impl Level {
    pub fn silent() -> Self {
        Self {
            rms: 0.0,
            floor: 0.0015,
            thr: 0.010,
        }
    }

    pub fn rms(self) -> f32 {
        self.rms
    }

    pub fn event(self) -> LevelEvent {
        LevelEvent {
            level: (self.rms / 0.08).clamp(0., 1.),
            rms: self.rms,
            muted: false,
        }
    }
}

struct Segment {
    audio: Vec<f32>,
    quiet: usize,
    speech: usize,
}

pub struct Vad {
    rate: usize,
    silence_ms: usize,
    max_secs: usize,
    min_speech_ms: usize,
    /// Quieter than this is never speech, and how many loud blocks in a row begin it.
    least: f32,
    onset: usize,
    floor: f32,
    pre_roll: usize,
    pre: VecDeque<Block>,
    hot: usize,
    segment: Option<Segment>,
}

impl Vad {
    pub fn new(rate: u32) -> Self {
        Self::new_with_silence_ms(rate, DEFAULT_SILENCE_MS)
    }

    pub fn new_with_silence_ms(rate: u32, silence_ms: usize) -> Self {
        Self::with_limit(rate, silence_ms, MAX_SECS, MIN_SPEECH_MS)
    }

    /// `max_secs`: a longer sentence is cut there. `min_speech_ms`: anything shorter is none.
    pub fn with_limit(rate: u32, silence_ms: usize, max_secs: usize, min_speech_ms: usize) -> Self {
        let pre_roll = pre_roll_blocks(rate as usize);
        Self {
            rate: rate as usize,
            silence_ms: silence_ms.max(250),
            max_secs,
            min_speech_ms,
            least: 0.010,
            onset: 3,
            floor: 0.004,
            pre_roll,
            pre: VecDeque::with_capacity(pre_roll),
            hot: 0,
            segment: None,
        }
    }

    /// A key is held, so somebody does want to speak: also a short "tak" is a sentence.
    pub fn for_dictation(rate: u32) -> Self {
        Self::with_limit(rate, DEFAULT_SILENCE_MS, MAX_SECS, 180)
    }

    /// Short spoken commands ("ekran na żywo" and "Hej Desk"): catches quiet onset syllables
    /// and brief 1-word commands ("stop", "wstecz", "ciszej") without clipping their start,
    /// while keeping the adaptive noise floor and rejecting single-block clicks.
    pub fn for_commands(rate: u32, silence_ms: usize) -> Self {
        Self {
            least: 0.0055,
            onset: 2,
            floor: 0.002,
            ..Self::with_limit(rate, silence_ms, MAX_SECS, 180)
        }
    }

    /// The voice from a phone in a call, 16 kHz: the phone took the noise and the echo away, and what is left can be
    /// quiet. A block lasts 64 ms here, so a short "tak" is only three of them.
    pub fn for_call(rate: u32) -> Self {
        Self { least: 0.005, onset: 2, floor: 0.0015, ..Self::with_limit(rate, 650, MAX_SECS, 180) }
    }

    pub fn push(&mut self, x: Block) -> (Level, Option<Vec<f32>>) {
        let rms = (x.iter().map(|x| x * x).sum::<f32>() / N as f32).sqrt();
        if self.segment.is_none() {
            self.floor += (rms - self.floor) * if rms < self.floor * 2. { 0.02 } else { 0.001 };
            self.floor = self.floor.max(0.0015);
        }
        let thr = (self.floor * 3.2).max(self.least);
        let level = Level {
            rms,
            floor: self.floor,
            thr,
        };
        let Some(segment) = self.segment.as_mut() else {
            if self.pre.len() == self.pre_roll {
                self.pre.pop_front();
            }
            self.pre.push_back(x);
            self.hot = if rms > thr { self.hot + 1 } else { 0 };
            if self.hot == self.onset {
                self.segment = Some(Segment {
                    audio: self.pre.drain(..).flatten().collect(),
                    speech: self.hot * N,
                    quiet: 0,
                });
                self.hot = 0;
            }
            return (level, None);
        };

        segment.audio.extend_from_slice(&x);
        if rms > thr * 0.7 {
            segment.quiet = 0;
            segment.speech += N;
        } else {
            segment.quiet += N;
        }
        if segment.quiet * 1000 >= self.rate * self.silence_ms || segment.audio.len() >= self.rate * self.max_secs {
            return (level, self.finish());
        }
        (level, None)
    }

    /// A sentence that something else than the gate has found, with its first blocks and how many of them were loud.
    pub fn begin(&mut self, blocks: Vec<Block>, loud: usize) {
        self.pre.clear();
        self.hot = 0;
        self.segment = Some(Segment { audio: blocks.into_iter().flatten().collect(), speech: loud * N, quiet: 0 });
    }

    /// Seeds the pre-roll ring buffer without starting a segment (used when Desk finishes
    /// speaking so a sentence that began in the last 450 ms of Desk's speech keeps its start).
    pub fn seed_pre(&mut self, blocks: Vec<Block>) {
        self.pre.clear();
        let skip = blocks.len().saturating_sub(self.pre_roll);
        for block in blocks.into_iter().skip(skip) {
            self.pre.push_back(block);
        }
        self.hot = 0;
    }

    /// Someone is making a sound now: a sentence has begun and has not ended.
    pub fn hearing(&self) -> bool {
        self.segment.is_some()
    }

    /// Parakeet is offline. Decode a fresh prefix about once per second.
    pub fn partial(&self) -> Option<&[f32]> {
        let segment = self.segment.as_ref()?;
        (segment.quiet == 0 && segment.speech % self.rate < N && segment.speech >= self.rate)
            .then_some(segment.audio.as_slice())
    }

    /// Fast ~550 ms partial cadence for interactive dictation so words stream live into the input box.
    pub fn partial_fast(&self) -> Option<&[f32]> {
        let segment = self.segment.as_ref()?;
        let step = (self.rate * 11 / 20).max(N);
        let total = segment.speech + segment.quiet;
        (segment.speech >= step && segment.quiet < self.rate / 2 && total % step < N)
            .then_some(segment.audio.as_slice())
    }

    /// How much of the sentence so far was loud. The same number later: only silence has come since.
    pub fn spoken(&self) -> usize {
        self.segment.as_ref().map_or(0, |segment| segment.speech)
    }

    /// How long the sentence is that is being said now, with the sound kept from before it.
    pub fn sentence(&self) -> Option<usize> {
        self.segment.as_ref().map(|segment| segment.audio.len())
    }

    /// The sentence when its words seem to be over (`PAUSE_MS` of silence), once for every such pause.
    pub fn paused(&self) -> Option<&[f32]> {
        let segment = self.segment.as_ref()?;
        let pause = self.rate * PAUSE_MS / 1000;
        (segment.quiet >= pause && segment.quiet - N < pause).then_some(segment.audio.as_slice())
    }

    /// Key-up also ends speech, without waiting for 700 ms of silence.
    pub fn finish(&mut self) -> Option<Vec<f32>> {
        let mut segment = self.segment.take()?;
        segment.audio.truncate(self.rate * self.max_secs);
        (segment.speech * 1000 >= self.rate * self.min_speech_ms).then_some(segment.audio)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const RATE: u32 = 48_000;

    fn push(vad: &mut Vad, blocks: usize, amp: f32) -> Vec<Vec<f32>> {
        (0..blocks).filter_map(|_| vad.push([amp; N]).1).collect()
    }

    #[test]
    fn adaptive_floor_and_three_consecutive_hot_blocks() {
        let mut vad = Vad::new(RATE);
        push(&mut vad, 120, 0.);
        let (level, _) = vad.push([0.; N]);
        assert_eq!((level.floor, level.thr, level.rms), (0.0015, 0.010, 0.));
        push(&mut vad, 2, 0.1);
        push(&mut vad, 1, 0.009);
        push(&mut vad, 2, 0.1);
        assert!(vad.segment.is_none());
        let (level, _) = vad.push([0.1; N]);
        assert!((level.rms - 0.1).abs() < 1e-5);
        assert_eq!(vad.segment.as_ref().unwrap().audio.len(), vad.pre_roll * N);
        assert!(vad.pre_roll * N * 1000 / RATE as usize >= 850);
        push(&mut vad, 15, 0.009); // Above the lower threshold during speech.
        assert!(vad.finish().is_some());
    }

    #[test]
    fn commands_gate_catches_quiet_onset_and_keeps_pre_roll_at_high_rates() {
        let mut vad48 = Vad::for_commands(48_000, 950);
        assert!(vad48.pre_roll * N * 1000 / 48_000 >= 850);
        push(&mut vad48, 60, 0.001);
        push(&mut vad48, 12, 0.007); // Quiet command below laptop gate's 0.010 floor.
        let out = push(&mut vad48, 60, 0.001);
        assert_eq!(out.len(), 1, "quiet spoken command must trigger");
        assert!(out[0].len() >= vad48.pre_roll * N, "pre-roll preserved before onset");

        // Single-block click is still ignored.
        let mut click = Vad::for_commands(48_000, 950);
        push(&mut click, 30, 0.001);
        push(&mut click, 1, 0.2);
        assert!(push(&mut click, 60, 0.001).is_empty());

        // 96 kHz keeps the same ~900 ms pre-roll window instead of halving to 256 ms.
        let vad96 = Vad::for_commands(96_000, 950);
        assert!(vad96.pre_roll * N * 1000 / 96_000 >= 850);
    }

    #[test]
    fn a_call_hears_a_quiet_voice_and_a_short_word_but_not_a_click() {
        let heard = |mut vad: Vad, blocks, amp| {
            push(&mut vad, 30, 0.0008);
            push(&mut vad, blocks, amp);
            push(&mut vad, 60, 0.0008).len()
        };
        assert_eq!(heard(Vad::for_call(16_000), 20, 0.008), 1, "a quiet voice");
        assert_eq!(heard(Vad::with_limit(16_000, 850, 14, 180), 20, 0.008), 0, "which the gate for a laptop misses");
        assert_eq!(heard(Vad::for_call(16_000), 3, 0.05), 1, "a short word");
        assert_eq!(heard(Vad::for_call(16_000), 1, 0.2), 0, "a click");
    }

    #[test]
    fn silence_blips_and_release_at_300_ms() {
        for blocks in [0, 13, 14, 15, 20] {
            let mut vad = Vad::new(RATE);
            push(&mut vad, blocks, 0.1);
            assert_eq!(vad.finish().is_some(), blocks >= 15);
            assert!(vad.finish().is_none());
            assert!(push(&mut vad, 90, 0.).is_empty());
        }
    }

    #[test]
    fn speech_then_950_ms_silence() {
        let mut vad = Vad::new(RATE);
        push(&mut vad, 20, 0.1);
        assert!(push(&mut vad, 44, 0.).is_empty());
        let output = push(&mut vad, 50, 0.);
        assert_eq!(output.len(), 1);
        assert_eq!(output[0].len(), 65 * N);
    }

    #[test]
    fn partials_and_fourteen_second_cap() {
        let mut vad = Vad::new(RATE);
        push(&mut vad, 46, 0.1);
        assert!(vad.partial().is_none());
        vad.push([0.1; N]);
        assert_eq!(vad.partial().unwrap().len(), 47 * N);
        let result = push(&mut vad, 613, 0.1);
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].len(), 14 * RATE as usize);
    }

    #[test]
    fn partial_fast_emits_around_half_second() {
        let mut vad = Vad::new(RATE);
        let mut hits = 0;
        for _ in 0..40 {
            let _ = vad.push([0.1; N]);
            if vad.partial_fast().is_some() {
                hits += 1;
            }
        }
        assert!(hits >= 1, "expected fast partial before 1 second");
    }

    #[test]
    fn a_pause_is_told_once_and_speech_after_it_is_noticed() {
        let mut vad = Vad::new(RATE);
        push(&mut vad, 20, 0.1);
        let spoken = vad.spoken();
        let mut pauses = 0;
        for _ in 0..30 {
            vad.push([0.; N]);
            pauses += usize::from(vad.paused().is_some());
        }
        assert_eq!((pauses, vad.spoken()), (1, spoken), "silence adds nothing to the words");
        push(&mut vad, 5, 0.1);
        assert!(vad.spoken() > spoken);
        for _ in 0..12 {
            vad.push([0.; N]);
            pauses += usize::from(vad.paused().is_some());
        }
        assert_eq!(pauses, 2);
        vad.finish();
        assert_eq!(vad.spoken(), 0);
    }

    #[test]
    fn level_event_has_the_frontend_field_names_and_is_normalized() {
        let mut vad = Vad::new(16000);
        let (loud, _) = vad.push([0.5; N]);
        let json = serde_json::to_value(loud.event()).unwrap();
        assert_eq!(json["level"], 1.0);
        assert_eq!(json["muted"], false);
        assert!((json["rms"].as_f64().unwrap() - 0.5).abs() < 1e-5);
        let mut keys: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["level", "muted", "rms"]);
    }
}
