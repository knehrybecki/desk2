//! Runtime adapters for the pure router. A routing decision never changes permissions.
use crate::router::{self, Availability, Budget, BudgetState, Decision, Profile};
use std::collections::BTreeMap;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// A bounded CLI probe. Never uses a shell or falls back to a model prompt.
pub fn capture(program: &Path, args: &[&str], timeout: Duration) -> Option<String> {
    use std::io::Read;
    let mut child = Command::new(program).args(args).env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = vec![];
        let ok = stdout.by_ref().take(512 * 1024 + 1).read_to_end(&mut bytes).is_ok();
        let _ = tx.send((ok && bytes.len() <= 512 * 1024).then(|| String::from_utf8_lossy(&bytes).into_owned()));
    });
    let until = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(s)) => return s.success().then(|| rx.recv_timeout(until.saturating_duration_since(Instant::now())).ok().flatten()).flatten(),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(20)),
            _ => { let _ = child.kill(); let _ = child.wait(); return None; }
        }
    }
}

pub fn current_availability(allowed: &[&str]) -> Availability {
    let (support, home) = (crate::env::support_dir(), crate::env::home());
    let layout = crate::layout::load(&crate::layout::desk2_path(&support));
    let mut agents = crate::agents::list(&layout.agents);
    // Routing distinguishes the legacy Gemini CLI from Antigravity.
    if let Some(gemini) = agents.iter_mut().find(|a| a.id == "gemini") {
        gemini.installed = crate::agents::which("gemini").is_some();
    }
    if let Some(agy) = agents.iter_mut().find(|a| a.id == "antigravity") {
        agy.id = "agy".into();
    }
    let ids: Vec<String> = agents.iter().filter(|a| a.installed && (allowed.is_empty() || allowed.contains(&a.id.as_str()))).map(|a| a.id.clone()).collect();
    let state = support.join("state");
    let readings = crate::usage::usage(&ids, &state, &home);
    let mut av = router::availability(&agents, &readings, &BTreeMap::new());
    av.installed.retain(|a| ids.contains(a));
    let mut accounts = crate::accounts::list(&support, &home);
    accounts.sort_by_key(|a| !a.is_default);
    for a in accounts.into_iter().filter(|a| ids.contains(&a.agent)) {
        av.accounts.entry(a.agent).or_default().push(a.id);
    }
    let account_readings = crate::accounts::usage(&support, &home, &state, &ids);
    apply_account_readings(&mut av, &account_readings);
    if ids.iter().any(|id| id == "agy") {
        if let Some(snapshot) = crate::usage::agy_usage_json() {
            av.spent.extend(crate::usage::agy_spent(&snapshot, chrono::Utc::now().timestamp().max(0) as u64));
        }
    }
    av
}

fn apply_account_readings(av: &mut Availability, readings: &[crate::accounts::AccountUsage]) {
    // A precise account reading can override the provider aggregate only for
    // that account. Unknown accounts must not silently become usable again.
    let agents: std::collections::BTreeSet<_> = readings.iter().map(|r| r.agent.as_str()).collect();
    for agent in agents {
        if let Some(reason) = av.spent.remove(agent) {
            for id in av.accounts.get(agent).into_iter().flatten() {
                if !readings.iter().any(|r| &r.account_id == id) { av.spent.insert(format!("account:{id}"), reason.clone()); }
            }
        }
    }
    for a in readings {
        if a.windows.iter().any(|w| w.used_percent >= 99.5) {
            av.spent.insert(format!("account:{}", a.account_id), "wykorzystany limit konta".into());
        }
    }
}

pub fn choose(support: &Path, who: &str, agent: &str, model: &str, effort: &str, account_id: &str,
    profile: &Profile, av: &Availability, exclude: &[String]) -> Result<Decision, String> {
    router::validate_choice(agent, model, effort)?;
    if agent == router::AUTO {
        if !account_id.is_empty() { return Err("W trybie Auto konto wybierają reguły. Usuń ręczny wybór konta.".into()); }
        router::resolve(support, who, profile, av, exclude, chrono::Utc::now().timestamp_millis())
    } else {
        // A manual selection is never silently replaced by Auto.
        Ok(Decision { agent: agent.into(), model: model.into(), effort: effort.into(), account_id: account_id.into(), reason: "Wybór ręczny".into(), skipped: vec![] })
    }
}

#[derive(Debug, Default)]
pub struct Attempt {
    pub text: String,
    pub tokens: u64,
    pub estimated: bool,
    pub error: Option<String>,
}

/// Bounded, auditable fallback. Caller always passes the original permissions to each attempt.
pub fn execute_with(support: &Path, req: &crate::automations::RunRequest, av: &Availability,
    mut attempt: impl FnMut(&crate::automations::RunRequest, Option<u64>) -> Attempt) -> Result<String, String> {
    execute_with_progress(support, req, av, &|_| {}, |req, remaining, _| attempt(req, remaining))
}

pub fn execute_with_progress(support: &Path, req: &crate::automations::RunRequest, av: &Availability,
    progress: &dyn Fn(&str), mut attempt: impl FnMut(&crate::automations::RunRequest, Option<u64>, &dyn Fn(u64)) -> Attempt) -> Result<String, String> {
    let s = &req.bot.spec;
    let who = format!("bot:{}", req.bot.id);
    let budget = Budget { limit_tokens: s.token_budget, ..Budget::default() };
    let mut excluded = vec![];
    let mut reasons = vec![];
    let profile = router::profile_from_prompt(&s.prompt);
    for _ in 0..16 {
        let status = router::budget_status(support, &who, budget)?;
        if status.state == BudgetState::Stop { return Err("Osiągnięto dzienny budżet tokenów bota. Wstrzymano uruchomienie.".into()); }
        let decision = choose(support, &who, &s.agent, &s.model, &s.effort, &s.account_id, &profile, av, &excluded)?;
        let mut next = req.clone();
        next.bot.spec.agent = decision.agent.clone();
        next.bot.spec.model = decision.model.clone();
        next.bot.spec.effort = decision.effort.clone();
        next.bot.spec.account_id = decision.account_id.clone();
        // Preserve the exact permission object, triggers and user prompt across a limit retry.
        if !reasons.is_empty() {
            next.memory.push_str("\nPoprzednia próba osiągnęła limit dostawcy. Najpierw sprawdź stan pracy; nie powtarzaj wykonanych operacji ani wysyłek.");
        }
        reasons.push(format!("{} / {} / {}: {}", decision.agent, decision.model, decision.effort, decision.reason));
        let reason = reasons.join("\n");
        progress(&reason);
        let warned = std::cell::Cell::new(false);
        let meter = |used| {
            if router::budget_state(&budget, status.used_tokens.saturating_add(used)) != BudgetState::Ok && !warned.replace(true) {
                progress(&format!("{reason}\nWykorzystano co najmniej 80% budżetu tokenów."));
            }
        };
        let out = attempt(&next, status.remaining, &meter);
        router::record_tokens(support, &who, out.tokens)?;
        if s.agent == router::AUTO { router::record_run(support, &decision.model, out.tokens)?; }
        let after = router::budget_status(support, &who, budget)?;
        let warning = if after.state != BudgetState::Ok { "\nUwaga: wykorzystano co najmniej 80% budżetu tokenów." } else { "" };
        let accounting = if out.estimated { " (szacunek tekstu, CLI nie podał tokenów)" } else { "" };
        if let Some(error) = out.error {
            if s.agent == router::AUTO && router::is_limit_error(&error) {
                excluded.push(if decision.account_id.is_empty() { decision.agent.clone() } else { format!("account:{}", decision.account_id) });
                continue;
            }
            return Err(format!("{}\n{error}{warning}", reasons.join("\n")));
        }
        return Ok(format!("{}\nTokeny: {}{accounting}{warning}\n{}", reasons.join("\n"), out.tokens, out.text));
    }
    Err("Auto: wyczerpano listę dostępnych kont. Nie rozpoczęto kolejnej próby.".into())
}

#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus { pub ports: Vec<u16>, pub downloaded: Option<String>, pub active_background: usize }
static DOWNLOADED: OnceLock<Mutex<Option<String>>> = OnceLock::new();
pub fn downloaded(version: Option<String>) {
    *DOWNLOADED.get_or_init(|| Mutex::new(None)).lock().unwrap_or_else(|e| e.into_inner()) = version;
}
pub fn parse_ports(text: &str) -> Vec<u16> {
    let mut ports: Vec<u16> = text.lines().filter_map(|line| line.trim().strip_prefix('n')?.rsplit(':').next()?.parse().ok()).collect();
    ports.sort_unstable(); ports.dedup(); ports
}
pub fn status() -> RuntimeStatus {
    let ports = if cfg!(windows) {
        crate::agents::which("powershell.exe").and_then(|bin| capture(&bin, &["-NoProfile", "-NonInteractive", "-Command", "Get-NetTCPConnection -State Listen | Select-Object -ExpandProperty LocalPort"], Duration::from_secs(3)))
            .map(|s| { let mut ports: Vec<u16> = s.lines().filter_map(|line| line.trim().parse().ok()).collect(); ports.sort_unstable(); ports.dedup(); ports }).unwrap_or_default()
    } else {
        crate::agents::which("lsof").and_then(|bin| capture(&bin, &["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "n"], Duration::from_secs(3)))
            .map(|s| parse_ports(&s)).unwrap_or_default()
    };
    RuntimeStatus { ports, downloaded: DOWNLOADED.get_or_init(|| Mutex::new(None)).lock().unwrap_or_else(|e| e.into_inner()).clone(), active_background: 0 }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fallback_preserves_permissions_and_stops_before_budgeted_launch() {
        let dir = tempfile::tempdir().unwrap();
        let mut spec = crate::automations::BotSpec::default();
        spec.agent = "auto".into(); spec.token_budget = 100;
        let req = crate::automations::RunRequest { bot: crate::automations::Bot { id: "a".into(), created_ms: 0, spec }, memory: String::new(), trigger: "manual".into(), event_data: None };
        let av = Availability { installed: ["claude".into(), "codex".into()].into(), ..Default::default() };
        let mut calls = vec![];
        let answer = execute_with(dir.path(), &req, &av, |next, remaining| {
            assert_eq!(next.bot.spec.permissions, req.bot.spec.permissions);
            calls.push(next.bot.spec.agent.clone());
            if calls.len() == 1 { Attempt { tokens: 10, error: Some("usage limit reached".into()), ..Default::default() } }
            else { assert_eq!(remaining, Some(90)); Attempt { text: "done".into(), tokens: 90, ..Default::default() } }
        }).unwrap();
        assert_eq!(calls, ["claude", "codex"]);
        assert!(answer.contains("done") && answer.contains("80%"));
        assert!(execute_with(dir.path(), &req, &av, |_, _| panic!("must not launch")).is_err());
    }
    #[test]
    fn status_ports_are_real_unique_readings() {
        assert_eq!(parse_ports("p123\nn*:3000\nn127.0.0.1:8080\nn[::1]:3000\nninvalid"), [3000, 8080]);
        assert!(parse_ports("").is_empty());
    }
    #[test]
    fn precise_available_account_does_not_clear_exhausted_unknown_default() {
        let mut av = Availability { accounts: [("claude".into(), vec!["default".into(), "other".into()])].into(), spent: [("claude".into(), "full".into())].into(), ..Default::default() };
        apply_account_readings(&mut av, &[crate::accounts::AccountUsage { account_id: "other".into(), agent: "claude".into(), windows: vec![crate::usage::Window { label: "5h".into(), used_percent: 10.0, resets_at: 999 }] }]);
        assert!(av.spent.contains_key("account:default")); assert!(!av.spent.contains_key("account:other")); assert!(!av.spent.contains_key("claude"));
    }
    #[test]
    fn warning_and_reason_are_reported_while_bot_is_running() {
        let dir = tempfile::tempdir().unwrap();
        let mut spec = crate::automations::BotSpec::default(); spec.agent = "auto".into(); spec.token_budget = 100;
        let req = crate::automations::RunRequest { bot: crate::automations::Bot { id: "live".into(), created_ms: 0, spec }, memory: String::new(), trigger: "manual".into(), event_data: None };
        let av = Availability { installed: ["claude".into()].into(), ..Default::default() };
        let messages = std::cell::RefCell::new(Vec::new());
        execute_with_progress(dir.path(), &req, &av, &|text| messages.borrow_mut().push(text.to_string()), |_, _, meter| {
            meter(80); meter(81);
            assert_eq!(messages.borrow().iter().filter(|s| s.contains("80%")).count(), 1);
            Attempt { tokens: 81, text: "done".into(), ..Default::default() }
        }).unwrap();
        assert!(messages.borrow()[0].contains("claude"));
    }
}
