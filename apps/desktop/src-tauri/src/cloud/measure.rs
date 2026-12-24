//! Measured account-limit cost of tasks here vs in the cloud (`cloud-meter.json`).
//!
//! `decide` keeps work on this computer until both local and cloud costs have been
//! measured for every active usage window. Each completed task records the percentage
//! delta of windows whose reset timestamp did not roll over.

use super::Service;
use crate::usage::Window;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Keep the most recent samples per (service, window, place).
const MAX_SAMPLES: usize = 20;
/// Two readings belong to the same usage window if their reset time matches within a minute.
const RESET_TOLERANCE_SECS: u64 = 60;

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Bucket {
    here: Vec<f32>,
    cloud: Vec<f32>,
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Meter {
    /// Key: `"<service>:<window>"`, e.g. `"claude:5h"`.
    buckets: BTreeMap<String, Bucket>,
}

pub fn file(support: &Path) -> PathBuf {
    support.join("cloud-meter.json")
}

fn bucket_key(service: Service, window: &str) -> String {
    format!("{}:{window}", service.agent_id())
}

fn push_capped(samples: &mut Vec<f32>, value: f32) {
    if !value.is_finite() || value < 0.0 || value > 100.0 {
        return;
    }
    samples.push((value * 100.0).round() / 100.0);
    if samples.len() > MAX_SAMPLES {
        let drop = samples.len() - MAX_SAMPLES;
        samples.drain(..drop);
    }
}

fn median(samples: &[f32]) -> Option<f32> {
    if samples.is_empty() {
        return None;
    }
    let mut sorted: Vec<f32> = samples.iter().copied().filter(|v| v.is_finite()).collect();
    if sorted.is_empty() {
        return None;
    }
    sorted.sort_by(|a, b| a.total_cmp(b));
    let mid = sorted.len() / 2;
    Some(if sorted.len() % 2 == 1 {
        sorted[mid]
    } else {
        (sorted[mid - 1] + sorted[mid]) / 2.0
    })
}

impl Meter {
    pub fn load(path: &Path) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::accounts::write_atomic(path, &bytes)
    }

    pub fn record_sample(&mut self, service: Service, window: &str, in_cloud: bool, percent: f32) {
        let entry = self.buckets.entry(bucket_key(service, window)).or_default();
        let target = if in_cloud { &mut entry.cloud } else { &mut entry.here };
        push_capped(target, percent);
    }

    /// Records the percentage consumed between `before` and `after` for every window that did not roll over.
    /// Returns the largest measured window delta (used to display task cost).
    pub fn record_delta(
        &mut self,
        service: Service,
        in_cloud: bool,
        before: &[Window],
        after: &[Window],
    ) -> Option<f32> {
        let mut recorded: Option<f32> = None;
        for end in after {
            let Some(start) = before.iter().find(|w| {
                w.label == end.label && w.resets_at.abs_diff(end.resets_at) <= RESET_TOLERANCE_SECS
            }) else {
                continue;
            };
            let delta = (end.used_percent - start.used_percent) as f32;
            if delta.is_finite() && (0.0..=100.0).contains(&delta) {
                self.record_sample(service, &end.label, in_cloud, delta);
                recorded = Some(recorded.map_or(delta, |prev| prev.max(delta)));
            }
        }
        recorded
    }

    pub fn estimate(&self, service: Service, window: &str, in_cloud: bool) -> Option<f32> {
        let bucket = self.buckets.get(&bucket_key(service, window))?;
        let samples = if in_cloud { &bucket.cloud } else { &bucket.here };
        median(samples)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win(label: &str, used_percent: f64, resets_at: u64) -> Window {
        Window { label: label.into(), used_percent, resets_at, group: None }
    }

    #[test]
    fn records_deltas_and_ignores_rolled_over_windows() {
        let mut m = Meter::default();
        assert_eq!(m.estimate(Service::Claude, "5h", false), None);

        let before = vec![win("5h", 20.0, 1000), win("7d", 10.0, 9000)];
        let after = vec![win("5h", 31.0, 1005), win("7d", 12.0, 9000)];
        assert_eq!(m.record_delta(Service::Claude, true, &before, &after), Some(11.0));
        assert_eq!(m.estimate(Service::Claude, "5h", true), Some(11.0));
        assert_eq!(m.estimate(Service::Claude, "7d", true), Some(2.0));
        assert_eq!(m.estimate(Service::Claude, "5h", false), None);

        // Window rolled over (resets_at jumped): ignored so reset does not corrupt estimate.
        let rolled = vec![win("5h", 5.0, 19_000)];
        assert_eq!(m.record_delta(Service::Claude, true, &after, &rolled), None);
        assert_eq!(m.estimate(Service::Claude, "5h", true), Some(11.0));
    }

    #[test]
    fn median_persists_across_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let path = file(dir.path());
        let mut m = Meter::default();
        for v in [9.0, 10.0, 30.0] {
            m.record_sample(Service::Claude, "5h", false, v);
        }
        m.save(&path).unwrap();
        let loaded = Meter::load(&path);
        assert_eq!(loaded.estimate(Service::Claude, "5h", false), Some(10.0));
    }
}
