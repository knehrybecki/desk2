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
}
