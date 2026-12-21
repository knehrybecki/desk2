//! Streaming, zero-dependency speaker diarization with O(1) memory per speaker.
//!
//! - In dual-channel mode (`MicAndSystem`), the local microphone maps to `"me"`
//!   and remote system audio is clustered online into `"speaker_1"`, `"speaker_2"`, …
//! - In single-channel mode (`Mic`), all audio is clustered online into
//!   `"speaker_1"`, `"speaker_2"`, …
//! - Speaker embeddings use Goertzel log-band energies, zero-crossing rate, and
//!   autocorrelation pitch (F0), so inference is sub-millisecond and fully offline.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Maximum number of distinct clustered speakers kept in memory.
pub const MAX_SPEAKERS: usize = 8;

/// Default label for the local user in dual-channel recordings.
pub const ME_ID: &str = "me";
pub const ME_DEFAULT_NAME: &str = "Ja";

/// Goertzel probe frequencies spanning fundamental and formant voice regions (Hz).
const BAND_FREQS_HZ: [f32; 10] = [
    120.0, 220.0, 340.0, 500.0, 750.0, 1100.0, 1600.0, 2400.0, 3600.0, 5200.0,
];

/// Compact fixed-size acoustic embedding computed from one speech chunk.
/// `[0..10]`: log-scaled normalized Goertzel band energies.
/// `[10]`: normalized spectral centroid.
/// `[11]`: normalized zero-crossing rate.
/// `[12]`: normalized pitch (F0) estimate in [70 Hz, 400 Hz].
/// `[13]`: voicedness (autocorrelation peak strength).
pub const EMBEDDING_DIM: usize = 14;
pub type Embedding = [f32; EMBEDDING_DIM];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AudioChannel {
    Mic,
    System,
}

impl AudioChannel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mic => "mic",
            Self::System => "system",
        }
    }
}

/// Extract a deterministic, finite speaker embedding from mono PCM at `sample_rate`.
/// Returns `None` if the signal is empty or effectively silent.
pub fn extract_embedding(samples: &[f32], sample_rate: u32) -> Option<Embedding> {
    if samples.len() < 256 || sample_rate == 0 {
        return None;
    }
    // Analyze at most the middle 2 seconds so cost stays bounded on 14 s chunks.
    let max_len = (sample_rate as usize).saturating_mul(2);
    let slice = if samples.len() > max_len {
        let start = (samples.len() - max_len) / 2;
        &samples[start..start + max_len]
    } else {
        samples
    };

    let energy: f32 = slice.iter().map(|&s| s * s).sum::<f32>() / slice.len() as f32;
    let rms = energy.sqrt();
    if !rms.is_finite() || rms < 0.002 {
        return None;
    }

    // 1. Goertzel band energies (normalized by sample count and RMS).
    let sr = sample_rate as f32;
    let mut bands = [0.0f32; BAND_FREQS_HZ.len()];
    let mut band_sum = 0.0f32;
    let mut centroid_num = 0.0f32;
    // Decimate stride keeps Goertzel fast while preserving voice spectrum for 16 kHz.
    let win_len = slice.len().min(sample_rate as usize);
    let win = &slice[..win_len];
    for (i, &freq) in BAND_FREQS_HZ.iter().enumerate() {
        if freq >= sr * 0.48 {
            continue;
        }
        let mag = goertzel_magnitude(win, sr, freq);
        let safe_mag = if mag.is_finite() { mag.max(0.0) } else { 0.0 };
        bands[i] = safe_mag;
        band_sum += safe_mag;
        centroid_num += safe_mag * freq;
    }
    if band_sum <= 1e-9 {
        return None;
    }

    let mut emb = [0.0f32; EMBEDDING_DIM];
    for (i, &mag) in bands.iter().enumerate() {
        let ratio = (mag / band_sum).clamp(0.0, 1.0);
        // Log compression reduces dominance of a single loud harmonic.
        emb[i] = (1.0 + ratio * 15.0).ln() / 16.0_f32.ln();
    }

    let centroid_hz = (centroid_num / band_sum).clamp(0.0, sr * 0.5);
    emb[10] = (centroid_hz / 4000.0).clamp(0.0, 1.0);

    // 2. Zero-crossing rate.
    let mut zc = 0usize;
    for pair in win.windows(2) {
        if (pair[0] >= 0.0) != (pair[1] >= 0.0) {
            zc += 1;
        }
    }
    let zcr = zc as f32 / (win.len() - 1).max(1) as f32;
    emb[11] = (zcr * 3.0).clamp(0.0, 1.0);

    // 3. Autocorrelation pitch estimate (F0 in 70..400 Hz) + voicedness.
    let (f0_hz, voiced) = estimate_pitch(win, sample_rate);
    emb[12] = if f0_hz > 0.0 {
        ((f0_hz - 70.0) / 330.0).clamp(0.0, 1.0)
    } else {
        0.0
    };
    emb[13] = voiced.clamp(0.0, 1.0);

    Some(emb)
}

fn goertzel_magnitude(samples: &[f32], sample_rate: f32, target_hz: f32) -> f32 {
    let omega = 2.0 * std::f32::consts::PI * target_hz / sample_rate;
    let coeff = 2.0 * omega.cos();
    let mut s1 = 0.0f32;
    let mut s2 = 0.0f32;
    for &x in samples {
        let s0 = x + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    let power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
    power.max(0.0).sqrt() / samples.len().max(1) as f32
}

fn estimate_pitch(samples: &[f32], sample_rate: u32) -> (f32, f32) {
    let min_lag = (sample_rate / 400).max(1) as usize;
    let max_lag = ((sample_rate / 70) as usize).max(min_lag + 1);
    let n = samples.len().min((sample_rate as usize) / 2);
    if n <= max_lag + 16 {
        return (0.0, 0.0);
    }
    let limit = n - max_lag;
    let zero_lag: f32 = samples[..limit].iter().map(|&x| x * x).sum();
    if zero_lag <= 1e-8 {
        return (0.0, 0.0);
    }

    let mut best_lag = 0usize;
    let mut best_corr = 0.0f32;
    // Step by 1 around the pitch window for accurate Hz resolution.
    for lag in min_lag..=max_lag {
        let mut sum = 0.0f32;
        let mut lag_energy = 0.0f32;
        let mut i = 0;
        while i < limit {
            let a = samples[i];
            let b = samples[i + lag];
            sum += a * b;
            lag_energy += b * b;
            i += 2;
        }
        let denom = (zero_lag * 0.5 * lag_energy).sqrt().max(1e-8);
        let corr = sum / denom;
        if corr > best_corr {
            best_corr = corr;
            best_lag = lag;
        }
    }
    if best_lag == 0 || best_corr < 0.35 {
        return (0.0, best_corr.max(0.0));
    }
    (
        sample_rate as f32 / best_lag as f32,
        best_corr.clamp(0.0, 1.0),
    )
}

/// Distance in `[0, ~1.5]` combining spectral cosine distance and weighted F0 delta.
pub fn embedding_distance(a: &Embedding, b: &Embedding) -> f32 {
    let mut dot = 0.0f32;
    let mut na = 0.0f32;
    let mut nb = 0.0f32;
    for i in 0..12 {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    let cos = if na > 1e-9 && nb > 1e-9 {
        (dot / (na.sqrt() * nb.sqrt())).clamp(-1.0, 1.0)
    } else {
        1.0
    };
    let spec_dist = 1.0 - cos;

    // Include pitch distance when both chunks are confidently voiced.
    let pitch_dist = if a[13] >= 0.45 && b[13] >= 0.45 {
        (a[12] - b[12]).abs()
    } else {
        0.0
    };
    spec_dist * 0.75 + pitch_dist * 0.65
}

#[derive(Clone, Debug)]
struct Cluster {
    id: String,
    centroid: Embedding,
    count: u64,
}

/// Online speaker clusterer that keeps constant O(MAX_SPEAKERS) memory.
pub struct Diarizer {
    enabled: bool,
    dual_channel: bool,
    threshold: f32,
    clusters: Vec<Cluster>,
    speakers: BTreeMap<String, String>,
    last_cluster: Option<String>,
}

impl Diarizer {
    pub fn new(enabled: bool, dual_channel: bool) -> Self {
        Self {
            enabled,
            dual_channel,
            // Tuned so same speaker across slightly different words merges,
            // while distinct pitch/timbre profiles split cleanly.
            threshold: 0.20,
            clusters: Vec::new(),
            speakers: BTreeMap::new(),
            last_cluster: None,
        }
    }

    pub fn speakers(&self) -> &BTreeMap<String, String> {
        &self.speakers
    }

    pub fn rename(&mut self, id: &str, name: &str) -> bool {
        let trimmed = name.trim();
        if trimmed.is_empty() || !self.speakers.contains_key(id) {
            return false;
        }
        self.speakers.insert(id.to_string(), trimmed.to_string());
        true
    }

    /// Assign a speaker ID for one finalized speech segment and register its default display name.
    pub fn assign(&mut self, channel: AudioChannel, embedding: Option<Embedding>) -> String {
        if self.dual_channel && channel == AudioChannel::Mic {
            self.speakers
                .entry(ME_ID.to_string())
                .or_insert_with(|| ME_DEFAULT_NAME.to_string());
            return ME_ID.to_string();
        }

        if !self.enabled {
            let id = if self.dual_channel {
                "speaker_1"
            } else {
                ME_ID
            };
            let default_name = if self.dual_channel {
                "Osoba 1"
            } else {
                ME_DEFAULT_NAME
            };
            self.speakers
                .entry(id.to_string())
                .or_insert_with(|| default_name.to_string());
            return id.to_string();
        }

        let Some(emb) = embedding else {
            let fallback = self
                .last_cluster
                .clone()
                .unwrap_or_else(|| self.create_cluster_or_default([0.0; EMBEDDING_DIM]));
            return fallback;
        };

        if let Some((best_idx, best_dist)) = self
            .clusters
            .iter()
            .enumerate()
            .map(|(i, c)| (i, embedding_distance(&c.centroid, &emb)))
            .min_by(|a, b| a.1.total_cmp(&b.1))
        {
            if best_dist <= self.threshold || self.clusters.len() >= MAX_SPEAKERS {
                let cluster = &mut self.clusters[best_idx];
                // Bounded EMA update prevents drift over multi-hour meetings.
                let alpha = (1.0 / (cluster.count as f32 + 1.0)).max(0.15);
                for (c, &x) in cluster.centroid.iter_mut().zip(emb.iter()) {
                    *c = *c * (1.0 - alpha) + x * alpha;
                }
                cluster.count = cluster.count.saturating_add(1);
                let id = cluster.id.clone();
                self.last_cluster = Some(id.clone());
                return id;
            }
        }

        let id = self.create_cluster_or_default(emb);
        self.last_cluster = Some(id.clone());
        id
    }

    fn create_cluster_or_default(&mut self, centroid: Embedding) -> String {
        let num = self.clusters.len() + 1;
        let id = format!("speaker_{num}");
        self.clusters.push(Cluster {
            id: id.clone(),
            centroid,
            count: 1,
        });
        self.speakers
            .entry(id.clone())
            .or_insert_with(|| format!("Osoba {num}"));
        id
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_voice(rate: u32, secs: f32, f0: f32, harmonics: &[(f32, f32)]) -> Vec<f32> {
        let len = (rate as f32 * secs) as usize;
        (0..len)
            .map(|i| {
                let t = i as f32 / rate as f32;
                let mut s = 0.0f32;
                for &(mult, amp) in harmonics {
                    s += amp * (2.0 * std::f32::consts::PI * f0 * mult * t).sin();
                }
                (s * 0.25).clamp(-1.0, 1.0)
            })
            .collect()
    }

    #[test]
    fn separates_distinct_synthetic_speakers_and_merges_repeats() {
        let rate = 16_000;
        let voice_a1 = fake_voice(
            rate,
            1.5,
            115.0,
            &[(1.0, 1.0), (2.0, 0.7), (3.0, 0.4), (5.0, 0.1)],
        );
        let voice_a2 = fake_voice(
            rate,
            1.5,
            118.0,
            &[(1.0, 0.95), (2.0, 0.68), (3.0, 0.38), (5.0, 0.12)],
        );
        let voice_b = fake_voice(
            rate,
            1.5,
            255.0,
            &[(1.0, 0.6), (4.0, 0.8), (8.0, 0.9), (14.0, 0.6)],
        );

        let emb_a1 = extract_embedding(&voice_a1, rate).unwrap();
        let emb_a2 = extract_embedding(&voice_a2, rate).unwrap();
        let emb_b = extract_embedding(&voice_b, rate).unwrap();

        assert!(
            embedding_distance(&emb_a1, &emb_a2) < embedding_distance(&emb_a1, &emb_b),
            "same voice should be closer than distinct voice"
        );

        let mut d = Diarizer::new(true, false);
        let s1 = d.assign(AudioChannel::Mic, Some(emb_a1));
        let s2 = d.assign(AudioChannel::Mic, Some(emb_b));
        let s3 = d.assign(AudioChannel::Mic, Some(emb_a2));

        assert_eq!(s1, "speaker_1");
        assert_eq!(s2, "speaker_2");
        assert_eq!(s3, "speaker_1");
        assert_eq!(
            d.speakers().get("speaker_1").map(String::as_str),
            Some("Osoba 1")
        );
        assert_eq!(
            d.speakers().get("speaker_2").map(String::as_str),
            Some("Osoba 2")
        );
    }

    #[test]
    fn dual_channel_always_labels_mic_as_me_and_clusters_system_separately() {
        let rate = 16_000;
        let voice_a = fake_voice(rate, 1.2, 120.0, &[(1.0, 1.0), (2.0, 0.6), (4.0, 0.2)]);
        let voice_b = fake_voice(rate, 1.2, 270.0, &[(1.0, 0.5), (6.0, 0.9), (12.0, 0.7)]);

        let mut d = Diarizer::new(true, true);
        assert_eq!(
            d.assign(AudioChannel::Mic, extract_embedding(&voice_a, rate)),
            ME_ID
        );
        assert_eq!(
            d.assign(AudioChannel::System, extract_embedding(&voice_a, rate)),
            "speaker_1"
        );
        assert_eq!(
            d.assign(AudioChannel::System, extract_embedding(&voice_b, rate)),
            "speaker_2"
        );

        assert!(d.rename(ME_ID, "Jan"));
        assert!(d.rename("speaker_1", "Anna"));
        assert!(!d.rename("missing", "X"));
        assert!(!d.rename("speaker_1", "   "));
        assert_eq!(d.speakers().get(ME_ID).map(String::as_str), Some("Jan"));
        assert_eq!(
            d.speakers().get("speaker_1").map(String::as_str),
            Some("Anna")
        );
    }

    #[test]
    fn silent_or_short_audio_returns_none_and_disabled_mode_uses_single_label() {
        assert!(extract_embedding(&[0.0; 100], 16_000).is_none());
        assert!(extract_embedding(&[0.0001; 16_000], 16_000).is_none());

        let mut d = Diarizer::new(false, true);
        assert_eq!(d.assign(AudioChannel::Mic, None), ME_ID);
        assert_eq!(d.assign(AudioChannel::System, None), "speaker_1");
        assert_eq!(d.speakers().len(), 2);
    }

    #[test]
    fn caps_cluster_count_at_max_speakers() {
        let mut d = Diarizer::new(true, false);
        for k in 0..(MAX_SPEAKERS + 5) {
            let mut emb = [0.0f32; EMBEDDING_DIM];
            emb[k % 10] = 1.0;
            emb[12] = (k as f32 / (MAX_SPEAKERS + 5) as f32).clamp(0.0, 1.0);
            emb[13] = 0.9;
            let _ = d.assign(AudioChannel::Mic, Some(emb));
        }
        assert!(d.speakers().len() <= MAX_SPEAKERS);
    }
}
