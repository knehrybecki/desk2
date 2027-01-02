//! Nightly improvement with measurement: Desk runs the benchmark command itself,
//! takes the median of repeated runs, guards protected measurement files, and keeps
//! only changes that beat the noise threshold while keeping project tests green.

use super::checks::Queue;
use super::verify::runner::{CheckStatus, DEFAULT_TIMEOUT_SECS, execute};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

pub const DEFAULT_REPEATS: u8 = 5;
pub const MIN_REPEATS: u8 = 3;
pub const MAX_REPEATS: u8 = 9;

fn default_repeats() -> u8 {
    DEFAULT_REPEATS
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Direction {
    Less,
    More,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Threshold {
    Absolute(f64),
    Percent(f64),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Measure {
    /// Command executed by Desk (never editable by the agent).
    pub command: String,
    pub direction: Direction,
    #[serde(default)]
    pub unit: String,
    pub min_improvement: Threshold,
    #[serde(default = "default_repeats")]
    pub repeats: u8,
    #[serde(default)]
    pub protected_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed_files: Vec<String>,
}

impl Measure {
    pub fn clamped_repeats(&self) -> u8 {
        self.repeats.clamp(MIN_REPEATS, MAX_REPEATS)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoundOutcome {
    Kept,
    Worse,
    Noise,
    TestsFailed,
    TouchedMeasureFile,
    MeasureError,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleStats {
    pub median: f64,
    pub min: f64,
    pub max: f64,
    pub iqr: f64,
    pub samples: Vec<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasureRound {
    pub round: u32,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub files: Vec<String>,
    pub before: f64,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub after: Option<f64>,
    #[serde(default)]
    pub samples: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub delta: Option<f64>,
    pub outcome: RoundOutcome,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub commit: Option<String>,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default)]
    pub at_ms: i64,
}

/// Deterministic parser for a numeric metric from command stdout.
/// 1. Looks for `DESK_METRIC=<num>` or `METRIC=<num>` (case-insensitive, last occurrence wins).
/// 2. Falls back to the last non-empty line containing a single number with an optional unit.
/// Rejects NaN, ±inf, empty output, or unparseable text.
pub fn parse_metric(output: &str) -> Result<f64, String> {
    let mut tagged: Option<f64> = None;
    for raw in output.lines() {
        let line = raw.trim();
        let upper = line.to_ascii_uppercase();
        let rest = if upper.starts_with("DESK_METRIC=") {
            Some(&line["DESK_METRIC=".len()..])
        } else if upper.starts_with("METRIC=") {
            Some(&line["METRIC=".len()..])
        } else {
            None
        };
        if let Some(val_str) = rest {
            tagged = Some(parse_number_with_unit(val_str)?);
        }
    }
    if let Some(v) = tagged {
        return Ok(v);
    }

    let last = output
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .ok_or_else(|| "Polecenie pomiaru nie wypisało żadnego wyniku.".to_string())?;
    parse_number_with_unit(last)
}

fn parse_number_with_unit(raw: &str) -> Result<f64, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("Pusty wynik pomiaru.".into());
    }
    let token = s.split_whitespace().next().unwrap_or("");
    let cleaned = token.trim_end_matches(|c: char| {
        c.is_ascii_alphabetic() || c == '%' || c == '/'
    });
    if cleaned.is_empty() {
        return Err(format!("Nie można odczytać liczby z wyniku: „{s}”."));
    }
    let value: f64 = cleaned
        .replace(',', ".")
        .parse()
        .map_err(|_| format!("Niepoprawna liczba w wyniku pomiaru: „{s}”."))?;
    if !value.is_finite() {
        return Err(format!("Wynik pomiaru nie jest skończoną liczbą: „{s}”."));
    }
    Ok(value)
}

/// Computes median, min, max, and interquartile range (IQR) for non-empty finite samples.
pub fn summarize_samples(samples: &[f64]) -> Result<SampleStats, String> {
    if samples.is_empty() {
        return Err("Brak próbek pomiaru.".into());
    }
    if samples.iter().any(|v| !v.is_finite()) {
        return Err("Próbki pomiaru zawierają nieskończoną lub niepoprawną wartość.".into());
    }
    let mut sorted = samples.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let n = sorted.len();
    let median = percentile_sorted(&sorted, 0.5);
    let q1 = percentile_sorted(&sorted, 0.25);
    let q3 = percentile_sorted(&sorted, 0.75);
    Ok(SampleStats {
        median,
        min: sorted[0],
        max: sorted[n - 1],
        iqr: (q3 - q1).max(0.0),
        samples: samples.to_vec(),
    })
}

fn percentile_sorted(sorted: &[f64], p: f64) -> f64 {
    let n = sorted.len();
    if n == 1 {
        return sorted[0];
    }
    let idx = p * (n - 1) as f64;
    let lo = idx.floor() as usize;
    let hi = idx.ceil() as usize;
    if lo == hi {
        sorted[lo]
    } else {
        sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo as f64)
    }
}

/// Evaluates `median` against current `best` using `direction` and noise `threshold`.
/// Returned `delta` is positive when the new median is better than `best`.
pub fn evaluate_improvement(
    direction: Direction,
    threshold: &Threshold,
    best: f64,
    median: f64,
) -> (f64, RoundOutcome) {
    let delta = match direction {
        Direction::Less => best - median,
        Direction::More => median - best,
    };
    if delta <= 0.0 {
        return (delta, RoundOutcome::Worse);
    }
    let meets = match *threshold {
        Threshold::Absolute(min_abs) => delta >= min_abs.max(0.0),
        Threshold::Percent(min_pct) => {
            if best == 0.0 {
                delta > 0.0
            } else {
                (delta / best.abs()) * 100.0 >= min_pct.max(0.0)
            }
        }
    };
    if meets {
        (delta, RoundOutcome::Kept)
    } else {
        (delta, RoundOutcome::Noise)
    }
}

fn norm_path(p: &str) -> String {
    p.trim().replace('\\', "/").trim_start_matches("./").trim_end_matches('/').to_string()
}

fn matches_rule(file: &str, rule: &str) -> bool {
    let f = norm_path(file);
    let r = norm_path(rule);
    if r.is_empty() {
        return false;
    }
    if let Some(prefix) = r.strip_suffix("/*") {
        return f == prefix || f.starts_with(&format!("{prefix}/"));
    }
    f == r || f.starts_with(&format!("{r}/"))
}

/// Checks whether the agent touched any protected measurement file or modified a file
/// outside `allowed_files` (when `allowed_files` is non-empty).
/// Returns `Some(violated_files)` if a rule was broken, or `None` when clean.
pub fn check_touched_files(
    changed_files: &[String],
    protected_files: &[String],
    allowed_files: &[String],
) -> Option<Vec<String>> {
    let mut bad = Vec::new();
    for file in changed_files {
        let touched_protected = protected_files.iter().any(|r| matches_rule(file, r));
        let outside_allowed = !allowed_files.is_empty()
            && !allowed_files.iter().any(|r| matches_rule(file, r));
        if touched_protected || outside_allowed {
            bad.push(file.clone());
        }
    }
    if bad.is_empty() { None } else { Some(bad) }
}

/// Runs `measure.command` `repeats` times through Desk's safe verification runner and queue.
pub fn run_measure(
    project: &Path,
    worktree_dir: &Path,
    support: &Path,
    measure: &Measure,
    queue: &dyn Queue,
    queue_id: &str,
    stop: &Arc<AtomicBool>,
) -> Result<SampleStats, String> {
    let repeats = measure.clamped_repeats();
    let mut samples = Vec::with_capacity(repeats as usize);
    let limit = Duration::from_secs(DEFAULT_TIMEOUT_SECS);

    for i in 0..repeats {
        if stop.load(Ordering::SeqCst) {
            return Err("Pomiar przerwany.".into());
        }
        let slot = format!("{queue_id}:m{i}");
        while !queue.take(&slot, &worktree_dir.to_string_lossy()) {
            if stop.load(Ordering::SeqCst) {
                return Err("Pomiar przerwany.".into());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        let res = execute(project, worktree_dir, support, &measure.command, limit, stop.clone(), || true);
        queue.release(&slot);

        if res.status != CheckStatus::Passed {
            return Err(format!(
                "Polecenie pomiaru nie powiodło się (próba {}/{}, status {:?}).",
                i + 1,
                repeats,
                res.status
            ));
        }
        let val = parse_metric(&res.output)?;
        samples.push(val);
    }
    summarize_samples(&samples)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tagged_and_last_line_metrics() {
        assert_eq!(parse_metric("info\nDESK_METRIC=1420.5\ndone").unwrap(), 1420.5);
        assert_eq!(parse_metric("metric=980ms\n").unwrap(), 980.0);
        assert_eq!(parse_metric("building...\n  1234.5 ms \n\n").unwrap(), 1234.5);
        assert_eq!(parse_metric("42,5%").unwrap(), 42.5);
        assert!(parse_metric("DESK_METRIC=NaN").is_err());
        assert!(parse_metric("DESK_METRIC=inf").is_err());
        assert!(parse_metric("   \n  ").is_err());
        assert!(parse_metric("no numbers here").is_err());
    }

    #[test]
    fn computes_median_and_iqr() {
        let stats = summarize_samples(&[1435.0, 1412.0, 1420.0, 1429.0, 1418.0]).unwrap();
        assert_eq!(stats.median, 1420.0);
        assert_eq!(stats.min, 1412.0);
        assert_eq!(stats.max, 1435.0);
        assert_eq!(stats.iqr, 11.0); // Q3=1429, Q1=1418

        let even = summarize_samples(&[10.0, 20.0, 30.0, 40.0]).unwrap();
        assert_eq!(even.median, 25.0);
    }

    #[test]
    fn evaluates_less_and_more_with_noise_threshold() {
        let abs = Threshold::Absolute(30.0);
        assert_eq!(evaluate_improvement(Direction::Less, &abs, 1420.0, 1230.0), (190.0, RoundOutcome::Kept));
        assert_eq!(evaluate_improvement(Direction::Less, &abs, 1230.0, 1212.0), (18.0, RoundOutcome::Noise));
        assert_eq!(evaluate_improvement(Direction::Less, &abs, 1230.0, 1250.0), (-20.0, RoundOutcome::Worse));

        let pct = Threshold::Percent(5.0);
        assert_eq!(evaluate_improvement(Direction::More, &pct, 100.0, 106.0), (6.0, RoundOutcome::Kept));
        assert_eq!(evaluate_improvement(Direction::More, &pct, 100.0, 103.0), (3.0, RoundOutcome::Noise));
        assert_eq!(evaluate_improvement(Direction::More, &pct, 100.0, 95.0), (-5.0, RoundOutcome::Worse));
    }

    #[test]
    fn guards_protected_and_allowed_files() {
        let protected = vec!["scripts/bench-startup.ts".into(), "package.json".into()];
        let allowed = vec!["apps/desktop/src/main.tsx".into(), "apps/desktop/src/lib".into()];

        assert_eq!(
            check_touched_files(&["apps/desktop/src/lib/boot.ts".into()], &protected, &allowed),
            None
        );
        assert_eq!(
            check_touched_files(&["scripts/bench-startup.ts".into()], &protected, &allowed),
            Some(vec!["scripts/bench-startup.ts".into()])
        );
        assert_eq!(
            check_touched_files(&["apps/desktop/src/other.ts".into()], &protected, &allowed),
            Some(vec!["apps/desktop/src/other.ts".into()])
        );
    }
}
