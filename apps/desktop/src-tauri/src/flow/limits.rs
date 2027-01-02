//! How much of its limit an account has used, as far as Desk can tell without asking
//! anybody: from the status lines of its Claude sessions and the files of its Codex ones.
use super::run::Limit;
use crate::usage::{Window, claude_windows, freshest};
use std::path::Path;

/// The fullest window decides: any one of them stops the work.
pub fn worst(windows: &[Window], now_s: u64) -> Option<Limit> {
    let open = windows.iter().filter(|w| w.resets_at > now_s);
    let fullest = open.max_by(|a, b| a.used_percent.total_cmp(&b.used_percent).then(a.resets_at.cmp(&b.resets_at)))?;
    Some(Limit { used: fullest.used_percent, resets_ms: i64::try_from(fullest.resets_at).ok()?.checked_mul(1000)? })
}

/// Result of checking whether an agent has enough remaining limit for a scheduled start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReserveDecision {
    /// Enough limit left (on `account_id` when known), or reserve is disabled (`0%`).
    Allow { account_id: Option<String> },
    /// No eligible account of this agent has at least `required_pct` remaining.
    Wait { left_pct: u8, required_pct: u8, resets_ms: i64 },
    /// Agent does not report limits — never hold the start.
    Unknown,
}

/// Checks whether a scheduled start may run given `reserve_pct` (0 disables) and
/// `(account_id, limit)` readings for the agent's accounts.
/// - `pinned_account`: when `Some` and `!auto_failover`, only that account is eligible.
/// - If no eligible account has a known limit, returns `Unknown` (do not block).
/// - Otherwise picks the eligible account with the highest remaining percentage (`100 - used`).
pub fn check_reserve(
    reserve_pct: u8,
    pinned_account: Option<&str>,
    auto_failover: bool,
    readings: &[(String, Option<Limit>)],
) -> ReserveDecision {
    if reserve_pct == 0 {
        return ReserveDecision::Allow { account_id: pinned_account.filter(|s| !s.is_empty()).map(ToString::to_string) };
    }
    let pinned = pinned_account.filter(|s| !s.is_empty());
    let eligible: Vec<(&str, &Limit)> = readings
        .iter()
        .filter(|(id, _)| auto_failover || pinned.is_none_or(|p| p == id.as_str()))
        .filter_map(|(id, lim)| lim.as_ref().map(|l| (id.as_str(), l)))
        .collect();
    if eligible.is_empty() {
        return ReserveDecision::Unknown;
    }
    let left_of = |l: &Limit| -> u8 { (100.0 - l.used).clamp(0.0, 100.0).floor() as u8 };
    // Prefer an eligible account that meets the reserve; among them, highest remaining %.
    if let Some((best_id, _)) = eligible
        .iter()
        .filter(|(_, l)| left_of(l) >= reserve_pct)
        .max_by_key(|(_, l)| left_of(l))
    {
        return ReserveDecision::Allow { account_id: Some((*best_id).to_string()) };
    }
    // None met the reserve: report the best available % and earliest reset time.
    let best_left = eligible.iter().map(|(_, l)| left_of(l)).max().unwrap_or(0);
    let earliest_reset = eligible.iter().map(|(_, l)| l.resets_ms).min().unwrap_or(0);
    ReserveDecision::Wait { left_pct: best_left, required_pct: reserve_pct, resets_ms: earliest_reset }
}

/// The limit of a Claude account, from the sessions open on it right now.
pub fn claude(state_dir: &Path, slugs: &[String], now_s: u64) -> Option<Limit> {
    let readings = slugs.iter().filter_map(|slug| {
        let text = std::fs::read(state_dir.join(format!("{slug}.status"))).ok()?;
        claude_windows(&serde_json::from_slice(&text).ok()?, now_s)
    });
    worst(&freshest(readings), now_s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: u64 = 1_800_000_000;

    fn window(label: &str, used: f64, resets_at: u64) -> Window {
        Window { label: label.into(), used_percent: used, resets_at, group: None }
    }

    fn limit(used: f64, resets_s: u64) -> Option<Limit> {
        Some(Limit { used, resets_ms: resets_s as i64 * 1000 })
    }

    #[test]
    fn the_fullest_window_decides() {
        assert_eq!(worst(&[window("5h", 36.0, NOW + 60), window("7d", 100.0, NOW + 9000)], NOW), limit(100.0, NOW + 9000));
        assert_eq!(worst(&[window("5h", 93.0, NOW + 60), window("7d", 40.0, NOW + 9000)], NOW), limit(93.0, NOW + 60));
        // Both are used up: the work can start only when the later one is back.
        assert_eq!(worst(&[window("5h", 100.0, NOW + 60), window("7d", 100.0, NOW + 9000)], NOW), limit(100.0, NOW + 9000));
        assert_eq!(worst(&[window("7d", 100.0, NOW + 9000), window("5h", 100.0, NOW + 60)], NOW), limit(100.0, NOW + 9000));
    }

    #[test]
    fn a_window_that_was_reset_says_nothing() {
        assert_eq!(worst(&[window("5h", 100.0, NOW), window("7d", 40.0, NOW + 9000)], NOW), limit(40.0, NOW + 9000));
        assert_eq!(worst(&[window("5h", 100.0, NOW - 1)], NOW), None);
        assert_eq!(worst(&[], NOW), None);
    }

    /// Two accounts are open side by side: one must not pass for the other.
    #[test]
    fn a_claude_account_is_read_only_from_its_own_sessions() {
        let t = tempfile::tempdir().unwrap();
        let status = |slug: &str, used: f64, resets: u64| {
            let text = json!({ "rate_limits": { "five_hour": { "used_percentage": used, "resets_at": resets } } }).to_string();
            std::fs::write(t.path().join(format!("{slug}.status")), text).unwrap();
        };
        status("dom-1", 20.0, NOW + 600);
        status("dom-2", 31.0, NOW + 600);
        status("firma-1", 95.0, NOW + 900);
        std::fs::write(t.path().join("dom-3.status"), "{ucięte").unwrap();
        let of = |slugs: &[&str]| claude(t.path(), &slugs.iter().map(ToString::to_string).collect::<Vec<_>>(), NOW);
        assert_eq!(of(&["dom-1", "dom-2", "dom-3"]), limit(31.0, NOW + 600), "the fresher reading of the same window");
        assert_eq!(of(&["firma-1"]), limit(95.0, NOW + 900));
        assert_eq!(of(&["dom-3", "nie-ma"]), None);
        assert_eq!(of(&[]), None);
    }

    #[test]
    fn check_reserve_handles_threshold_zero_unknown_and_multi_account() {
        let r_low = ("acc-1".to_string(), Some(Limit { used: 82.0, resets_ms: 10_000 })); // 18% left
        let r_high = ("acc-2".to_string(), Some(Limit { used: 38.0, resets_ms: 20_000 })); // 62% left
        let r_none = ("acc-3".to_string(), None);

        // 0% disables reserve check
        assert_eq!(check_reserve(0, Some("acc-1"), false, &[r_low.clone()]), ReserveDecision::Allow { account_id: Some("acc-1".into()) });
        // Agent without limit readings -> Unknown (never blocks)
        assert_eq!(check_reserve(30, None, false, &[r_none.clone()]), ReserveDecision::Unknown);
        assert_eq!(check_reserve(30, None, false, &[]), ReserveDecision::Unknown);
        // Below threshold on single account -> Wait
        assert_eq!(
            check_reserve(30, None, false, &[r_low.clone()]),
            ReserveDecision::Wait { left_pct: 18, required_pct: 30, resets_ms: 10_000 }
        );
        // Second account of same agent meets threshold -> Allow second account
        assert_eq!(
            check_reserve(30, None, false, &[r_low.clone(), r_high.clone()]),
            ReserveDecision::Allow { account_id: Some("acc-2".into()) }
        );
        // Pinned account without auto_failover waits even if another account has reserve
        assert_eq!(
            check_reserve(30, Some("acc-1"), false, &[r_low.clone(), r_high.clone()]),
            ReserveDecision::Wait { left_pct: 18, required_pct: 30, resets_ms: 10_000 }
        );
        // Pinned account WITH auto_failover switches to second account
        assert_eq!(
            check_reserve(30, Some("acc-1"), true, &[r_low, r_high]),
            ReserveDecision::Allow { account_id: Some("acc-2".into()) }
        );
    }
}
