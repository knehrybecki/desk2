//! Observed account quota snapshots, never estimated tokens or billing.
use crate::accounts::AccountUsage;
use serde::{Deserialize, Serialize};
use std::path::Path;
pub const RETENTION_SECONDS: u64 = 90 * 86_400;
const BUCKET_SECONDS: u64 = 15 * 60;
const MAX_SAMPLES: usize = 100_000;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub account_id: String,
    pub agent: String,
    pub recorded_at: u64,
    pub label: String,
    pub used_percent: f64,
    pub resets_at: u64,
}
fn retained(sample: &Sample, now: u64) -> bool {
    sample.recorded_at <= now && now.saturating_sub(sample.recorded_at) <= RETENTION_SECONDS
        && matches!(sample.label.as_str(), "5h" | "7d")
        && sample.used_percent.is_finite() && (0.0..=100.0).contains(&sample.used_percent)
}
pub fn read(support: &Path, now: u64) -> Result<Vec<Sample>, String> {
    let path = support.join("usage-history.json");
    match std::fs::metadata(&path) {
        Ok(meta) if meta.len() > 32 * 1024 * 1024 => return Err("Historia zużycia jest zbyt duża.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(_) => return Err("Nie można odczytać historii zużycia.".into()),
        _ => {}
    }
    let bytes = std::fs::read(path).map_err(|_| "Nie można odczytać historii zużycia.")?;
    let mut samples: Vec<Sample> = serde_json::from_slice(&bytes).map_err(|_| "Nieprawidłowa historia zużycia.")?;
    samples.retain(|s| retained(s, now));
    samples.sort_by_key(|s| s.recorded_at);
    if samples.len() > MAX_SAMPLES { samples.drain(..samples.len() - MAX_SAMPLES); }
    Ok(samples)
}
pub fn record(support: &Path, usage: &[AccountUsage], now: u64) -> Result<(), String> {
    crate::accounts::with_store_lock(support, "usage-history.json", || {
        let mut samples = read(support, now)?;
        for account in usage {
            // Limits of single models would pass for the account's own under the same label.
            for window in account.windows.iter().filter(|w| w.group.is_none()) {
                let sample = Sample { account_id: account.account_id.clone(), agent: account.agent.clone(),
                    recorded_at: now, label: window.label.clone(), used_percent: window.used_percent, resets_at: window.resets_at };
                if !retained(&sample, now) { continue; }
                if let Some(old) = samples.iter_mut().rev().find(|s| s.account_id == sample.account_id && s.label == sample.label
                    && s.resets_at == sample.resets_at && s.recorded_at / BUCKET_SECONDS == now / BUCKET_SECONDS) {
                    old.used_percent = old.used_percent.max(sample.used_percent);
                    old.recorded_at = now;
                } else { samples.push(sample); }
            }
        }
        samples.sort_by_key(|s| s.recorded_at);
        if samples.len() > MAX_SAMPLES { samples.drain(..samples.len() - MAX_SAMPLES); }
        crate::accounts::write_atomic(&support.join("usage-history.json"), &serde_json::to_vec(&samples).map_err(|_| "Nie można zapisać historii zużycia.")?)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn reading(percent: f64) -> AccountUsage {
        AccountUsage { account_id: "fixture".into(), agent: "claude".into(), windows: vec![
            crate::usage::Window { label: "5h".into(), used_percent: percent, resets_at: 20_000_000, group: None }
        ] }
    }
    #[test]
    fn history_persists_observations_and_prunes_retention() {
        let dir = tempfile::tempdir().unwrap();
        let now = 10_000_000;
        record(dir.path(), &[reading(22.5)], now).unwrap();
        assert_eq!(read(dir.path(), now).unwrap()[0].used_percent, 22.5);
        record(dir.path(), &[reading(26.)], now + 60).unwrap();
        assert_eq!(read(dir.path(), now + 60).unwrap().len(), 1);
        assert_eq!(read(dir.path(), now + 60).unwrap()[0].used_percent, 26.);
        record(dir.path(), &[reading(12.)], now + RETENTION_SECONDS + 61).unwrap();
        let persisted = read(dir.path(), now + RETENTION_SECONDS + 61).unwrap();
        assert_eq!(persisted.len(), 1);
        assert_eq!(persisted[0].used_percent, 12.);
    }
    #[test]
    fn history_does_not_invent_zeroes_or_accept_invalid_values() {
        let dir = tempfile::tempdir().unwrap();
        let now = 10_000_000;
        record(dir.path(), &[], now).unwrap();
        assert!(read(dir.path(), now).unwrap().is_empty());
        record(dir.path(), &[reading(f64::NAN), reading(-4.), reading(101.)], now).unwrap();
        assert!(read(dir.path(), now).unwrap().is_empty());
    }
    #[test]
    fn history_preserves_peak_within_a_bucket_and_labels_resets_separately() {
        let dir = tempfile::tempdir().unwrap();
        let now = 10_000_000;
        record(dir.path(), &[reading(70.)], now).unwrap();
        record(dir.path(), &[reading(30.)], now + 1).unwrap();
        assert_eq!(read(dir.path(), now+1).unwrap()[0].used_percent, 70.);
        let mut reset = reading(2.);
        reset.windows[0].resets_at += 18000;
        record(dir.path(), &[reset], now+2).unwrap();
        assert_eq!(read(dir.path(), now+2).unwrap().len(), 2);
    }
}
