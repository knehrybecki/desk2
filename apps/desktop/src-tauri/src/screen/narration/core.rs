//! Platform-independent core logic for "Nagraj ekran i opowiedz":
//! - 9x8 dHash + 16x9 luma grid visual fingerprinting for change detection and deduplication.
//! - Frame selection with configurable cap (default 8, hard max 10) prioritizing start, end, and clicks.
//! - Safe step summarization reusing `replay::Act` and `replay::sensitive` (defense-in-depth).

use crate::screen::replay::{
    Act,
    record::RecordedStep,
    sensitive::{contains_sensitive_data, is_password_field_name},
};
use serde::{Deserialize, Serialize};

/// Default maximum number of screenshots sent to the agent.
pub const DEFAULT_MAX_FRAMES: usize = 8;
/// Minimum allowed user-configured frame cap.
pub const MIN_MAX_FRAMES: usize = 4;
/// Hard ceiling so a narration never overflows model context or token budgets.
pub const HARD_MAX_FRAMES: usize = 10;
/// Automatic local retention for sent narrations (7 days).
pub const TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
/// Hamming distance <= 6 on 64-bit dHash means near-identical screen states.
pub const DHASH_DUP_THRESHOLD: u32 = 6;
/// Hamming distance > 10 means a clear visual change worth capturing.
pub const DHASH_CHANGE_THRESHOLD: u32 = 10;
/// Fraction of 16x9 luma cells differing by >= 18/255 that triggers a change frame.
pub const LUMA_CHANGE_RATIO: f32 = 0.12;
/// Minimum milliseconds between two change-only frames.
pub const MIN_CHANGE_GAP_MS: u64 = 1200;
/// Working buffer ceiling during live capture before final reduction.
pub const MAX_CANDIDATE_FRAMES: usize = 24;

pub fn clamp_max_frames(requested: Option<u8>) -> usize {
    requested
        .map(usize::from)
        .unwrap_or(DEFAULT_MAX_FRAMES)
        .clamp(MIN_MAX_FRAMES, HARD_MAX_FRAMES)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FrameFingerprint {
    pub dhash: u64,
    pub grid: [u8; 144],
}

/// Computes a 64-bit horizontal difference hash (9x8 grayscale grid) from RGBA bytes.
pub fn compute_dhash_9x8(rgba: &[u8], width: u32, height: u32) -> u64 {
    if width == 0 || height == 0 || rgba.len() < (width as usize).saturating_mul(height as usize).saturating_mul(4) {
        return 0;
    }
    let mut luma = [0u8; 9 * 8];
    for gy in 0..8usize {
        let y = ((gy as u64 * u64::from(height)) / 8).min(u64::from(height - 1)) as usize;
        for gx in 0..9usize {
            let x = ((gx as u64 * u64::from(width)) / 9).min(u64::from(width - 1)) as usize;
            let off = (y * width as usize + x) * 4;
            let r = u32::from(rgba[off]);
            let g = u32::from(rgba[off + 1]);
            let b = u32::from(rgba[off + 2]);
            luma[gy * 9 + gx] = ((r * 77 + g * 150 + b * 29) >> 8) as u8;
        }
    }
    let mut hash = 0u64;
    let mut bit = 0u32;
    for gy in 0..8usize {
        for gx in 0..8usize {
            if luma[gy * 9 + gx] > luma[gy * 9 + gx + 1] {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    hash
}

/// Computes a coarse 16x9 luma grid for detecting localized UI changes (toasts, validation errors).
pub fn compute_grid_16x9(rgba: &[u8], width: u32, height: u32) -> [u8; 144] {
    let mut grid = [0u8; 144];
    if width == 0 || height == 0 || rgba.len() < (width as usize).saturating_mul(height as usize).saturating_mul(4) {
        return grid;
    }
    for gy in 0..9usize {
        let y = (((gy * 2 + 1) as u64 * u64::from(height)) / 18).min(u64::from(height - 1)) as usize;
        for gx in 0..16usize {
            let x = (((gx * 2 + 1) as u64 * u64::from(width)) / 32).min(u64::from(width - 1)) as usize;
            let off = (y * width as usize + x) * 4;
            let r = u32::from(rgba[off]);
            let g = u32::from(rgba[off + 1]);
            let b = u32::from(rgba[off + 2]);
            grid[gy * 16 + gx] = ((r * 77 + g * 150 + b * 29) >> 8) as u8;
        }
    }
    grid
}

pub fn fingerprint_rgba(rgba: &[u8], width: u32, height: u32) -> FrameFingerprint {
    FrameFingerprint {
        dhash: compute_dhash_9x8(rgba, width, height),
        grid: compute_grid_16x9(rgba, width, height),
    }
}

pub fn hamming_distance(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

/// Fraction of 16x9 cells whose luma changed by at least 18/255.
pub fn grid_change_ratio(a: &[u8; 144], b: &[u8; 144]) -> f32 {
    let changed = a
        .iter()
        .zip(b.iter())
        .filter(|(x, y)| x.abs_diff(**y) >= 18)
        .count();
    changed as f32 / 144.0
}

pub fn is_significant_change(prev: &FrameFingerprint, curr: &FrameFingerprint) -> bool {
    hamming_distance(prev.dhash, curr.dhash) > DHASH_CHANGE_THRESHOLD
        || grid_change_ratio(&prev.grid, &curr.grid) > LUMA_CHANGE_RATIO
}

pub fn is_near_duplicate(a: &FrameFingerprint, b: &FrameFingerprint) -> bool {
    hamming_distance(a.dhash, b.dhash) <= DHASH_DUP_THRESHOLD
        && grid_change_ratio(&a.grid, &b.grid) < 0.05
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrameTrigger {
    Start,
    Click,
    Change,
    End,
}

#[derive(Clone, Debug)]
pub struct CandidateFrame {
    pub id: String,
    pub path: String,
    pub timestamp_ms: u64,
    pub trigger: FrameTrigger,
    pub action_label: String,
    pub app: Option<String>,
    pub click_x: Option<f64>,
    pub click_y: Option<f64>,
    pub fingerprint: FrameFingerprint,
    pub change_score: f32,
}

#[derive(Debug)]
pub struct SelectionResult {
    pub kept: Vec<CandidateFrame>,
    pub dropped: Vec<CandidateFrame>,
    pub total_captured: usize,
    pub overflowed: bool,
}

/// Deduplicates near-identical adjacent frames and enforces `max_frames` (4..=10).
/// Preserves chronological order while prioritizing start, end, click frames, and largest visual changes.
pub fn select_frames(candidates: Vec<CandidateFrame>, max_frames: usize) -> SelectionResult {
    let cap = max_frames.clamp(MIN_MAX_FRAMES, HARD_MAX_FRAMES);
    let total_captured = candidates.len();
    if candidates.is_empty() {
        return SelectionResult {
            kept: Vec::new(),
            dropped: Vec::new(),
            total_captured: 0,
            overflowed: false,
        };
    }

    // Pass 1: deduplicate adjacent near-identical frames.
    // Click frames always beat non-click frames; otherwise keep the newer state.
    let mut deduped: Vec<CandidateFrame> = Vec::with_capacity(candidates.len());
    let mut dropped: Vec<CandidateFrame> = Vec::new();
    for frame in candidates {
        if let Some(prev) = deduped.last() {
            let near_dup = is_near_duplicate(&prev.fingerprint, &frame.fingerprint);
            let prev_is_click = prev.trigger == FrameTrigger::Click;
            let curr_is_click = frame.trigger == FrameTrigger::Click;
            let prev_is_start = prev.trigger == FrameTrigger::Start;
            let curr_is_end = frame.trigger == FrameTrigger::End;
            if near_dup && !(prev_is_click && curr_is_click) {
                if (prev_is_click && !curr_is_click) || (prev_is_start && !curr_is_click && !curr_is_end) {
                    dropped.push(frame);
                } else if let Some(old) = deduped.pop() {
                    dropped.push(old);
                    deduped.push(frame);
                }
                continue;
            }
        }
        deduped.push(frame);
    }

    if deduped.len() <= cap {
        return SelectionResult {
            kept: deduped,
            dropped,
            total_captured,
            overflowed: total_captured > cap,
        };
    }

    // Pass 2: cap overflow — keep first, last, click frames, then highest-change frames.
    let n = deduped.len();
    let mut chosen = vec![false; n];
    chosen[0] = true;
    chosen[n - 1] = true;
    let mut remaining = cap.saturating_sub(2);

    // Collect interior click indices.
    let click_indices: Vec<usize> = (1..n - 1)
        .filter(|&i| deduped[i].trigger == FrameTrigger::Click)
        .collect();
    if click_indices.len() <= remaining {
        for i in click_indices {
            chosen[i] = true;
            remaining -= 1;
        }
    } else if remaining > 0 {
        // Evenly sample click frames across the timeline.
        for slot in 0..remaining {
            let pos = (slot * (click_indices.len() - 1)) / remaining.max(1);
            let idx = click_indices[pos];
            if !chosen[idx] {
                chosen[idx] = true;
            }
        }
        remaining = 0;
    }

    if remaining > 0 {
        let mut other: Vec<usize> = (1..n - 1).filter(|&i| !chosen[i]).collect();
        other.sort_by(|&a, &b| {
            deduped[b]
                .change_score
                .partial_cmp(&deduped[a].change_score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| deduped[a].timestamp_ms.cmp(&deduped[b].timestamp_ms))
        });
        for idx in other.into_iter().take(remaining) {
            chosen[idx] = true;
        }
    }

    let mut kept = Vec::with_capacity(cap);
    for (idx, frame) in deduped.into_iter().enumerate() {
        if chosen[idx] {
            kept.push(frame);
        } else {
            dropped.push(frame);
        }
    }

    SelectionResult {
        kept,
        dropped,
        total_captured,
        overflowed: true,
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NarrationStep {
    pub index: usize,
    pub timestamp_ms: u64,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    pub protected: bool,
}

fn target_display_name(names: &[String], role: &str) -> String {
    names
        .iter()
        .map(|s| s.trim())
        .find(|s| !s.is_empty())
        .map(|s| {
            let clipped: String = s.chars().take(60).collect();
            clipped
        })
        .unwrap_or_else(|| role.trim_start_matches("AX").to_string())
}

/// Converts a `replay::record::RecordedStep` into a safe narration summary.
/// Defense-in-depth: NEVER includes password values, card numbers, IBAN/NRB, PESEL, or raw typed text.
pub fn summarize_recorded_step(recorded: &RecordedStep, timestamp_ms: u64) -> Option<NarrationStep> {
    let step = recorded.step.as_ref()?;
    let (label, app, protected) = match &step.act {
        Act::Open { app } => (format!("Przełączono okno: {app}"), Some(app.clone()), false),
        Act::Press { target, .. } => {
            if target.secret || is_password_field_name(&target.names) {
                (
                    "Klik: pole chronione (dane pominięte)".into(),
                    Some(target.app.clone()),
                    true,
                )
            } else {
                let name = target_display_name(&target.names, &target.role);
                (format!("Klik: „{name}”"), Some(target.app.clone()), false)
            }
        }
        Act::Type { target, text, ask, .. } => {
            let sensitive = *ask
                || target.secret
                || is_password_field_name(&target.names)
                || contains_sensitive_data(text);
            if sensitive {
                (
                    "Pole chronione (dane wrażliwe pominięte)".into(),
                    Some(target.app.clone()),
                    true,
                )
            } else {
                let name = target_display_name(&target.names, &target.role);
                (format!("Pole „{name}” — wpisano tekst"), Some(target.app.clone()), false)
            }
        }
        Act::Keys { target, combo, .. } => {
            if target.secret || is_password_field_name(&target.names) {
                (
                    "Skrót w polu chronionym (pominięto)".into(),
                    Some(target.app.clone()),
                    true,
                )
            } else {
                (format!("Skrót: {combo}"), Some(target.app.clone()), false)
            }
        }
        Act::Yourself { target } => (
            "Pole hasła (dane pominięte przez strażników)".into(),
            Some(target.app.clone()),
            true,
        ),
        Act::Navigate { url, .. } => (format!("Otwarto stronę: {url}"), None, false),
        Act::Select { target, .. } => {
            if target.secret || is_password_field_name(&target.names) {
                (
                    "Wybór w polu chronionym (dane pominięte)".into(),
                    Some(target.app.clone()),
                    true,
                )
            } else {
                let name = target_display_name(&target.names, &target.role);
                (format!("Wybór z listy „{name}”"), Some(target.app.clone()), false)
            }
        }
        Act::Verify { .. } => (
            "Sprawdzenie potwierdzenia na stronie".into(),
            None,
            false,
        ),
    };
    Some(NarrationStep {
        index: recorded.index,
        timestamp_ms,
        label,
        app: app.filter(|a| !a.trim().is_empty()),
        protected,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::replay::{
        Step,
        target::{Site, Target},
    };

    fn solid_rgba(w: u32, h: u32, val: u8) -> Vec<u8> {
        vec![val; (w * h * 4) as usize]
    }

    fn gradient_rgba(w: u32, h: u32, invert: bool) -> Vec<u8> {
        let mut out = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                let base = ((x * 255) / w.max(1)) as u8;
                let v = if invert { 255 - base } else { base };
                let _ = y;
                out.extend_from_slice(&[v, v, v, 255]);
            }
        }
        out
    }

    fn make_candidate(id: usize, ts: u64, trigger: FrameTrigger, dhash: u64, score: f32) -> CandidateFrame {
        CandidateFrame {
            id: format!("f{id}"),
            path: format!("/tmp/f{id}.jpg"),
            timestamp_ms: ts,
            trigger,
            action_label: format!("Step {id}"),
            app: Some("Chrome".into()),
            click_x: (trigger == FrameTrigger::Click).then_some(0.5),
            click_y: (trigger == FrameTrigger::Click).then_some(0.5),
            fingerprint: FrameFingerprint { dhash, grid: [((id * 37) % 255) as u8; 144] },
            change_score: score,
        }
    }

    #[test]
    fn fingerprint_detects_clear_visual_change_and_ignores_identical_frames() {
        let a = fingerprint_rgba(&gradient_rgba(64, 36, false), 64, 36);
        let a_same = fingerprint_rgba(&gradient_rgba(64, 36, false), 64, 36);
        let b = fingerprint_rgba(&gradient_rgba(64, 36, true), 64, 36);
        let dark = fingerprint_rgba(&solid_rgba(64, 36, 10), 64, 36);
        let bright = fingerprint_rgba(&solid_rgba(64, 36, 220), 64, 36);

        assert!(is_near_duplicate(&a, &a_same));
        assert!(!is_significant_change(&a, &a_same));
        assert!(is_significant_change(&a, &b));
        assert!(is_significant_change(&dark, &bright));
    }

    #[test]
    fn select_frames_deduplicates_and_prioritizes_start_end_and_clicks_on_overflow() {
        let mut items = Vec::new();
        items.push(make_candidate(0, 0, FrameTrigger::Start, 0x0000_0000_0000_0001, 1.0));
        // Duplicate of frame 0 (same dhash & grid)
        let mut dup = make_candidate(1, 500, FrameTrigger::Change, 0x0000_0000_0000_0001, 0.01);
        dup.fingerprint.grid = items[0].fingerprint.grid;
        items.push(dup);
        for i in 2..13 {
            let trig = if i == 4 || i == 8 || i == 10 {
                FrameTrigger::Click
            } else {
                FrameTrigger::Change
            };
            items.push(make_candidate(i, i as u64 * 1500, trig, (i as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15), i as f32 * 0.1));
        }
        items.push(make_candidate(13, 22_000, FrameTrigger::End, 0xFFFF_0000_FFFF_0000, 1.0));

        let res = select_frames(items, 8);
        assert_eq!(res.total_captured, 14);
        assert!(res.overflowed);
        assert_eq!(res.kept.len(), 8);
        assert_eq!(res.dropped.len(), 6);
        // Must keep start, end, and all 3 click frames in chronological order.
        let ids: Vec<&str> = res.kept.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(ids.first().copied(), Some("f0"));
        assert_eq!(ids.last().copied(), Some("f13"));
        assert!(ids.contains(&"f4"));
        assert!(ids.contains(&"f8"));
        assert!(ids.contains(&"f10"));
        assert!(res.kept.windows(2).all(|w| w[0].timestamp_ms <= w[1].timestamp_ms));
    }

    #[test]
    fn summarize_recorded_step_never_leaks_passwords_or_sensitive_values() {
        let target = Target {
            app: "Chrome".into(),
            window: "Panel".into(),
            site: Site::At("https://crm.example".into()),
            role: "AXTextField".into(),
            names: vec!["Numer konta".into()],
            id: String::new(),
            path: Vec::new(),
            near: Vec::new(),
            secret: false,
            modal: false,
            web: false,
        };
        let iban_step = RecordedStep {
            index: 0,
            step: Some(Step {
                label: None,
                act: Act::Type {
                    target: target.clone(),
                    text: "PL61 1090 1014 0000 0712 1981 2874".into(),
                    ask: false,
                    replace: false,
                },
            }),
            needs_target: false,
            note: None,
            has_image: false,
        };
        let summary = summarize_recorded_step(&iban_step, 4000).unwrap();
        assert!(summary.protected);
        assert!(!summary.label.contains("1090"));
        assert!(!summary.label.contains("PL61"));

        let pwd_step = RecordedStep {
            index: 1,
            step: Some(Step {
                label: None,
                act: Act::Yourself { target },
            }),
            needs_target: false,
            note: None,
            has_image: false,
        };
        let pwd_summary = summarize_recorded_step(&pwd_step, 5000).unwrap();
        assert!(pwd_summary.protected);
    }
}
