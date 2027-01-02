//! Runtime adapters for the pure router. A routing decision never changes permissions.
use crate::router::{self, Availability, Budget, BudgetState, Decision, Profile};
use std::collections::BTreeMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// A bounded CLI probe. Never uses a shell or falls back to a model prompt.
pub fn capture(program: &Path, args: &[&str], timeout: Duration) -> Option<String> {
    use std::io::Read;
    let mut child = crate::background::command(program).args(args).env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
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

const DEFAULT_RUNTIME_COOLDOWN_SECS: u64 = 15 * 60;

#[derive(Clone, Debug)]
struct RuntimeSpent {
    reason: String,
    until: Instant,
    /// When it refused, Unix seconds.
    at: i64,
}

static RUNTIME_SPENT: OnceLock<Mutex<BTreeMap<String, RuntimeSpent>>> = OnceLock::new();

fn runtime_spent_map() -> &'static Mutex<BTreeMap<String, RuntimeSpent>> {
    RUNTIME_SPENT.get_or_init(|| Mutex::new(BTreeMap::new()))
}

/// Marks a provider or specific account temporarily exhausted after a runtime limit error.
pub fn mark_runtime_spent(agent: &str, account_id: &str, reason: &str, ttl_secs: u64) {
    let key = if !account_id.trim().is_empty() {
        format!("account:{}", account_id.trim())
    } else if !agent.trim().is_empty() {
        agent.trim().to_string()
    } else {
        return;
    };
    let ttl = Duration::from_secs(if ttl_secs == 0 { DEFAULT_RUNTIME_COOLDOWN_SECS } else { ttl_secs });
    let why = if reason.trim().is_empty() {
        "limit dostawcy (cooldown)".to_string()
    } else {
        reason.trim().to_string()
    };
    let now = Instant::now();
    let mut map = runtime_spent_map().lock().unwrap_or_else(|e| e.into_inner());
    map.retain(|_, entry| entry.until > now);
    map.insert(key, RuntimeSpent { reason: why, until: now + ttl, at: chrono::Utc::now().timestamp() });
}

/// The account said at `at` that it has room: a refusal before that no longer counts. A refusal without an account
/// was one of the default account.
pub fn has_room(agent: &str, account_id: &str, is_default: bool, at: i64) {
    let account = format!("account:{account_id}");
    let mut map = runtime_spent_map().lock().unwrap_or_else(|e| e.into_inner());
    map.retain(|key, entry| entry.at >= at || !(*key == account || is_default && key == agent));
}

fn apply_runtime_spent(av: &mut Availability) {
    let now = Instant::now();
    let mut map = runtime_spent_map().lock().unwrap_or_else(|e| e.into_inner());
    map.retain(|_, entry| entry.until > now);
    for (key, entry) in map.iter() {
        av.spent.entry(key.clone()).or_insert_with(|| entry.reason.clone());
    }
}

/// Each new question of Auto names the accounts that refused before. That is no new refusal: it must not make the
/// cooldown longer, or an account whose limit is back would stay out for as long as somebody asks.
pub(crate) fn record_excluded_cooldown(exclude: &[String]) {
    let known: Vec<String> = {
        let now = Instant::now();
        let map = runtime_spent_map().lock().unwrap_or_else(|e| e.into_inner());
        map.iter().filter(|(_, entry)| entry.until > now).map(|(key, _)| key.clone()).collect()
    };
    for item in exclude.iter().filter(|item| !known.contains(item)) {
        if let Some(account_id) = item.strip_prefix("account:").filter(|s| !s.trim().is_empty()) {
            mark_runtime_spent("", account_id, "limit konta (cooldown)", DEFAULT_RUNTIME_COOLDOWN_SECS);
        } else if matches!(item.as_str(), "claude" | "codex" | "gemini" | "agy" | "opencode" | "mistral-vibe") {
            mark_runtime_spent(item, "", "limit dostawcy (cooldown)", DEFAULT_RUNTIME_COOLDOWN_SECS);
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
    // Try the configured default account first, then other subscription profiles (e.g. ~/.claude-firma2),
    // before any API-key accounts.
    accounts.sort_by_key(|a| (!a.is_default, a.api_provider.is_some(), !a.builtin));
    for a in accounts.into_iter().filter(|a| ids.contains(&a.agent)) {
        av.accounts.entry(a.agent).or_default().push(a.id);
    }
    let account_readings = crate::accounts::usage(&support, &home, &state, &ids);
    apply_account_readings(&mut av, &account_readings);
    apply_runtime_spent(&mut av);
    // What the agents said themselves, with the time: also for the accounts that nothing measures.
    av.spent.extend(crate::spent::current(&support).into_iter().map(|s| (s.key(), s.why())));
    av
}

/// Removes paid API-key accounts from automatic routing candidates so Auto / limit failover
/// never silently spends paid API keys without explicit consent.
pub fn strip_paid_accounts(av: &mut Availability, accounts: &[crate::accounts::Account]) {
    let paid: std::collections::HashSet<&str> = accounts
        .iter()
        .filter(|a| a.api_provider.is_some())
        .map(|a| a.id.as_str())
        .collect();
    if paid.is_empty() {
        return;
    }
    for ids in av.accounts.values_mut() {
        ids.retain(|id| !paid.contains(id.as_str()));
    }
}

/// Why this account cannot take work with this model. An empty account is the default one, the first on the list.
pub fn limited(av: &Availability, agent: &str, account_id: &str, model: &str) -> Option<String> {
    let account = Some(account_id).filter(|id| !id.is_empty()).or_else(|| av.accounts.get(agent)?.first().map(String::as_str));
    account.and_then(|id| av.account_spent(id, model)).or_else(|| av.spent_reason(agent, model)).cloned()
}

fn apply_account_readings(av: &mut Availability, readings: &[crate::accounts::AccountUsage]) {
    // A precise account reading can override the provider aggregate only when
    // the builtin account that produced the aggregate is itself measured;
    // unknown builtin/unmeasured accounts must not silently become usable again.
    let agents: std::collections::BTreeSet<_> = readings.iter().map(|r| r.agent.as_str()).collect();
    for agent in agents {
        if let Some(reason) = av.spent.remove(agent) {
            let builtin = format!("{agent}-default");
            let builtin_measured = readings.iter().any(|r| r.agent == agent && r.account_id == builtin);
            if !builtin_measured {
                for id in av.accounts.get(agent).into_iter().flatten() {
                    if !readings.iter().any(|r| r.agent == agent && &r.account_id == id) {
                        av.spent.insert(format!("account:{id}"), reason.clone());
                    }
                }
            }
        }
    }
    for a in readings {
        // Antigravity group limits already have their own routing keys, even with no reading for the other group.
        let agy = a.agent == "agy";
        if let Some(w) = crate::usage::deciding(&a.windows).into_iter()
            .find(|w| (!agy || w.group.is_none()) && w.used_percent >= router::SPENT_PERCENT)
        {
            av.spent.insert(
                format!("account:{}", a.account_id),
                format!("wykorzystany limit konta ({})", w.label),
            );
        }
    }
}

pub fn choose(support: &Path, who: &str, agent: &str, model: &str, effort: &str, account_id: &str,
    profile: &Profile, av: &Availability, exclude: &[String]) -> Result<Decision, String> {
    router::validate_choice(agent, model, effort)?;
    if agent == router::AUTO {
        if !account_id.is_empty() { return Err("W trybie Auto konto wybierają reguły. Usuń ręczny wybór konta.".into()); }
        if !exclude.is_empty() {
            record_excluded_cooldown(exclude);
        }
        router::resolve(support, who, profile, av, exclude, chrono::Utc::now().timestamp_millis())
    } else {
        // A manual selection is never silently replaced by Auto.
        Ok(Decision { agent: agent.into(), model: model.into(), effort: effort.into(), account_id: account_id.into(), reason: "Wybór ręczny".into(), skipped: vec![], bot_call_notice: None })
    }
}

#[derive(Debug, Default)]
pub struct Attempt {
    pub text: String,
    pub tokens: u64,
    pub estimated: bool,
    pub error: Option<String>,
    /// Tools that the agent wanted and nobody was there to allow.
    pub denied: Vec<String>,
    /// Said on the line of the error, for the owner only: where an attempt that ran out of time stopped.
    pub detail: String,
    /// What an attempt that ran out of time had done. Like `detail` not a part of `error`, which decides about retries.
    pub partial: String,
    /// What the owner should know before reading the answer, such as that the agent was cut short.
    pub note: Option<String>,
}

/// The note before the answer, but under its title: `parseReport` in packages/protocol takes a title only from the first line.
fn noted(note: &str, answer: &str) -> String {
    let answer = answer.trim();
    let (first, rest) = answer.split_once('\n').unwrap_or((answer, ""));
    if first.starts_with("# ") {
        return format!("{first}\n\n{note}\n\n{}", rest.trim_start()).trim_end().to_string();
    }
    format!("{note}\n\n{answer}")
}

/// Bounded, auditable fallback. Caller always passes the original permissions to each attempt.
pub fn execute_with(support: &Path, req: &crate::automations::RunRequest, av: &Availability,
    mut attempt: impl FnMut(&crate::automations::RunRequest, Option<u64>) -> Attempt) -> Result<String, String> {
    execute_with_progress(support, req, av, &|_| {}, |req, remaining, _| attempt(req, remaining))
}

fn push_unique(list: &mut Vec<String>, item: String) {
    if !list.iter().any(|existing| existing == &item) {
        list.push(item);
    }
}

fn is_account_available(av: &Availability, excluded: &[String], account_id: &str) -> bool {
    let key = format!("account:{account_id}");
    !av.spent.contains_key(&key) && !excluded.iter().any(|e| e == &key)
}

fn record_failed_attempt(av: &Availability, decision: &Decision, excluded: &mut Vec<String>) {
    let spent_account = if !decision.account_id.is_empty() {
        decision.account_id.as_str()
    } else {
        av.accounts
            .get(&decision.agent)
            .and_then(|ids| ids.first())
            .map(String::as_str)
            .unwrap_or("")
    };
    mark_runtime_spent(
        &decision.agent,
        spent_account,
        "limit dostawcy (cooldown)",
        DEFAULT_RUNTIME_COOLDOWN_SECS,
    );
    if !decision.account_id.is_empty() {
        push_unique(excluded, format!("account:{}", decision.account_id));
    } else if let Some(first_id) = av.accounts.get(&decision.agent).and_then(|ids| ids.first()) {
        push_unique(excluded, format!("account:{first_id}"));
    } else {
        push_unique(excluded, decision.agent.clone());
    }
    let has_other_account = av
        .accounts
        .get(&decision.agent)
        .is_some_and(|ids| ids.iter().any(|cid| is_account_available(av, excluded, cid)));
    if !has_other_account {
        push_unique(excluded, decision.agent.clone());
    }
}

fn resolve_manual_failover(
    support: &Path,
    who: &str,
    s: &crate::automations::BotSpec,
    profile: &Profile,
    av: &Availability,
    excluded: &[String],
) -> Option<Decision> {
    // 1. Switch to another non-spent, non-excluded account for the primary agent.
    if s.auto_failover && !excluded.iter().any(|e| e == &s.agent) {
        if let Some(next_account_id) = av
            .accounts
            .get(&s.agent)
            .and_then(|ids| ids.iter().find(|cid| is_account_available(av, excluded, cid)))
        {
            return Some(Decision {
                agent: s.agent.clone(),
                model: s.model.clone(),
                effort: s.effort.clone(),
                account_id: next_account_id.clone(),
                reason: format!("Failover: przełączono na konto {next_account_id}"),
                skipped: vec![],
                bot_call_notice: None,
            });
        }
    }

    // 2. Try explicit fallback_agent if configured and not yet exhausted.
    if !s.fallback_agent.is_empty()
        && router::validate_choice(&s.fallback_agent, &s.fallback_model, &s.fallback_effort).is_ok()
    {
        if s.fallback_agent == router::AUTO {
            if let Ok(mut d) = router::resolve(
                support,
                who,
                profile,
                av,
                excluded,
                chrono::Utc::now().timestamp_millis(),
            ) {
                d.reason = format!("Failover Auto: {}", d.reason);
                return Some(d);
            }
        } else {
            let fallback_installed =
                av.installed.is_empty() || av.installed.contains(&s.fallback_agent);
            if fallback_installed
                && !excluded.iter().any(|e| e == &s.fallback_agent)
                && !av.spent.contains_key(&s.fallback_agent)
                && av.spent_reason(&s.fallback_agent, &s.fallback_model).is_none()
            {
                let fb_account = match av.accounts.get(&s.fallback_agent) {
                    Some(ids) if !ids.is_empty() => ids
                        .iter()
                        .find(|cid| is_account_available(av, excluded, cid))
                        .cloned(),
                    _ => Some(String::new()),
                };
                if let Some(account_id) = fb_account {
                    return Some(Decision {
                        agent: s.fallback_agent.clone(),
                        model: s.fallback_model.clone(),
                        effort: s.fallback_effort.clone(),
                        account_id,
                        reason: format!("Failover: zapasowy model {}", s.fallback_agent),
                        skipped: vec![],
                        bot_call_notice: None,
                    });
                }
            }
        }
    }

    // 3. Fall back via Auto router across remaining installed providers/accounts.
    if s.auto_failover {
        if let Ok(mut d) = router::resolve(
            support,
            who,
            profile,
            av,
            excluded,
            chrono::Utc::now().timestamp_millis(),
        ) {
            d.reason = format!("Failover Auto: {}", d.reason);
            return Some(d);
        }
    }

    // 4. No fallback candidate remains.
    None
}

pub fn execute_with_progress(support: &Path, req: &crate::automations::RunRequest, av: &Availability,
    progress: &dyn Fn(&str), mut attempt: impl FnMut(&crate::automations::RunRequest, Option<u64>, &dyn Fn(u64)) -> Attempt) -> Result<String, String> {
    let s = &req.bot.spec;
    let who = format!("bot:{}", req.bot.id);
    let budget = Budget { limit_tokens: s.token_budget, ..Budget::default() };
    let mut excluded = vec![];
    let mut reasons = vec![];
    let profile = router::profile_from_prompt(&s.prompt);
    let mut next_decision: Option<Decision> = None;
    for _ in 0..16 {
        let status = router::budget_status(support, &who, budget)?;
        if status.state == BudgetState::Stop { return Err("Osiągnięto dzienny budżet tokenów bota. Wstrzymano uruchomienie.".into()); }
        let decision = match next_decision.take() {
            Some(d) => d,
            None => choose(support, &who, &s.agent, &s.model, &s.effort, &s.account_id, &profile, av, &excluded)?,
        };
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
        let detail = if out.detail.is_empty() { String::new() } else { format!(" {}", out.detail) };
        let partial = if out.partial.is_empty() { String::new() } else { format!("\n{}", out.partial) };
        if let Some(error) = out.error {
            if router::is_limit_error(&error) {
                if s.agent == router::AUTO {
                    mark_runtime_spent(&decision.agent, &decision.account_id, "limit dostawcy (cooldown)", DEFAULT_RUNTIME_COOLDOWN_SECS);
                    excluded.push(if decision.account_id.is_empty() { decision.agent.clone() } else { format!("account:{}", decision.account_id) });
                    continue;
                }
                if s.auto_failover || !s.fallback_agent.is_empty() {
                    record_failed_attempt(av, &decision, &mut excluded);
                    if let Some(fallback) = resolve_manual_failover(support, &who, s, &profile, av, &excluded) {
                        next_decision = Some(fallback);
                        continue;
                    }
                }
            }
            return Err(format!("{}\n{error}{detail}{partial}{warning}", reasons.join("\n")));
        }
        let head = format!("{}\nTokeny: {}{accounting}{warning}", reasons.join("\n"), out.tokens);
        let text = match &out.note {
            Some(note) => noted(note, &out.text),
            None => out.text,
        };
        // The agent ends such a run well, with a report of what it could not do.
        if !out.denied.is_empty() {
            return Err(format!("{head}\n{}{}\n{text}", crate::automations::DENIED, crate::automations::denied_names(&out.denied)));
        }
        return Ok(format!("{head}\n{text}"));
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
    /// The cooldown list belongs to the whole process: tests that touch it take turns and start from an empty one.
    fn own_cooldowns() -> std::sync::MutexGuard<'static, ()> {
        static TURN: Mutex<()> = Mutex::new(());
        let turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        runtime_spent_map().lock().unwrap_or_else(|e| e.into_inner()).clear();
        turn
    }
    #[test]
    fn fallback_preserves_permissions_and_stops_before_budgeted_launch() {
        let _turn = own_cooldowns();
        let dir = tempfile::tempdir().unwrap();
        let mut spec = crate::automations::BotSpec::default();
        spec.agent = "auto".into(); spec.token_budget = 100;
        let req = crate::automations::RunRequest { bot: crate::automations::Bot { id: "a".into(), created_ms: 0, spec, consecutive_empty_runs: 0, pause_reason: None, waiting_limit: None }, memory: String::new(), trigger: "manual".into(), event_data: None, tasks: vec![] };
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
    fn a_run_without_the_permissions_it_needed_did_not_go_well() {
        let dir = tempfile::tempdir().unwrap();
        let spec = crate::automations::BotSpec { agent: "claude".into(), ..Default::default() };
        let req = crate::automations::RunRequest { bot: crate::automations::Bot { id: "denied".into(), created_ms: 0, spec, consecutive_empty_runs: 0, pause_reason: None, waiting_limit: None }, memory: String::new(), trigger: "manual".into(), event_data: None, tasks: vec![] };
        let summary = execute_with(dir.path(), &req, &Availability::default(), |_, _| Attempt {
            tokens: 5, text: "I could not search.".into(), denied: vec!["Zoom".into(), "mcp__desk__Zoom".into(), "Pan".into()], ..Default::default()
        }).unwrap_err();
        assert!(summary.ends_with("\nTokeny: 5\nBrak uprawnień: Zoom, Pan\nI could not search."), "{summary}");
    }
    #[test]
    fn status_ports_are_real_unique_readings() {
        assert_eq!(parse_ports("p123\nn*:3000\nn127.0.0.1:8080\nn[::1]:3000\nninvalid"), [3000, 8080]);
        assert!(parse_ports("").is_empty());
    }
    #[test]
    fn precise_available_account_does_not_clear_exhausted_unknown_default() {
        let mut av = Availability { accounts: [("claude".into(), vec!["default".into(), "other".into()])].into(), spent: [("claude".into(), "full".into())].into(), ..Default::default() };
        apply_account_readings(&mut av, &[crate::accounts::AccountUsage { account_id: "other".into(), agent: "claude".into(), windows: vec![crate::usage::Window { label: "5h".into(), used_percent: 10.0, resets_at: 999, group: None }] }]);
        assert!(av.spent.contains_key("account:default")); assert!(!av.spent.contains_key("account:other")); assert!(!av.spent.contains_key("claude"));
    }
    #[test]
    fn warning_and_reason_are_reported_while_bot_is_running() {
        let dir = tempfile::tempdir().unwrap();
        let mut spec = crate::automations::BotSpec::default(); spec.agent = "auto".into(); spec.token_budget = 100;
        let req = crate::automations::RunRequest { bot: crate::automations::Bot { id: "live".into(), created_ms: 0, spec, consecutive_empty_runs: 0, pause_reason: None, waiting_limit: None }, memory: String::new(), trigger: "manual".into(), event_data: None, tasks: vec![] };
        let av = Availability { installed: ["claude".into()].into(), ..Default::default() };
        let messages = std::cell::RefCell::new(Vec::new());
        execute_with_progress(dir.path(), &req, &av, &|text| messages.borrow_mut().push(text.to_string()), |_, _, meter| {
            meter(80); meter(81);
            assert_eq!(messages.borrow().iter().filter(|s| s.contains("80%")).count(), 1);
            Attempt { tokens: 81, text: "done".into(), ..Default::default() }
        }).unwrap();
        assert!(messages.borrow()[0].contains("claude"));
    }

    #[test]
    fn a_run_cut_short_keeps_what_was_done_and_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let mut spec = crate::automations::BotSpec::default();
        spec.agent = "claude".into();
        let req = crate::automations::RunRequest { bot: crate::automations::Bot { id: "cut".into(), created_ms: 0, spec, consecutive_empty_runs: 0, pause_reason: None, waiting_limit: None }, memory: String::new(), trigger: "manual".into(), event_data: None, tasks: vec![] };
        let run = |attempt: fn() -> Attempt| execute_with(dir.path(), &req, &Availability::default(), |_, _| attempt());

        // Cut off without an answer: an error, followed by what was done.
        let failed = run(|| Attempt { error: Some("Przekroczono czas uruchomienia (30 min).".into()), detail: "Model pisał.".into(), partial: "Ostatnio bot napisał: found two".into(), ..Default::default() }).unwrap_err();
        assert!(failed.ends_with("Przekroczono czas uruchomienia (30 min). Model pisał.\nOstatnio bot napisał: found two"), "{failed}");

        // Cut short and asked for the answer: the note comes before it.
        let ok = run(|| Attempt { text: "the report".into(), note: Some("cut short".into()), ..Default::default() }).unwrap();
        assert!(ok.ends_with("\ncut short\n\nthe report"), "{ok}");
        // A title stays the first line, or the card would lose it.
        let titled = run(|| Attempt { text: "# Morning report\n\nAll well.\n\n## Urgent\n- One".into(), note: Some("cut short".into()), ..Default::default() }).unwrap();
        assert!(titled.ends_with("\n# Morning report\n\ncut short\n\nAll well.\n\n## Urgent\n- One"), "{titled}");
        let refused = run(|| Attempt { text: "the report".into(), note: Some("cut short".into()), denied: vec!["WebSearch".into()], ..Default::default() }).unwrap_err();
        assert!(refused.contains(crate::automations::DENIED) && refused.ends_with("\ncut short\n\nthe report"), "{refused}");
    }

    #[test]
    fn exhausted_default_claude_account_picks_secondary_profile_then_next_provider() {
        let mut av = Availability {
            installed: ["claude".into(), "codex".into(), "agy".into()].into(),
            accounts: [
                ("claude".into(), vec!["claude-default".into(), "claude-firma2".into()]),
                ("codex".into(), vec!["codex-default".into()]),
                ("agy".into(), vec!["agy-default".into()]),
            ].into(),
            spent: [("claude".into(), "7d window full".into())].into(),
        };
        apply_account_readings(&mut av, &[
            crate::accounts::AccountUsage {
                account_id: "claude-default".into(),
                agent: "claude".into(),
                windows: vec![crate::usage::Window { label: "7d".into(), used_percent: 100.0, resets_at: 999, group: None }],
            },
        ]);
        let prof = router::Profile { kind: router::Kind::Code, size: router::Size::Medium, needs_tools: true, needs_vision: false };
        let d = router::route(&prof, &router::default_rules(), &av, &[]).unwrap();
        assert_eq!((d.agent.as_str(), d.account_id.as_str()), ("claude", "claude-firma2"));
        assert!(d.reason.contains("claude-firma2") && d.reason.contains("pominięto") && d.reason.contains("claude-default"), "{}", d.reason);

        // Once the secondary Claude account is also exhausted (>= 99.5%), Auto moves cleanly to Codex.
        apply_account_readings(&mut av, &[
            crate::accounts::AccountUsage {
                account_id: "claude-firma2".into(),
                agent: "claude".into(),
                windows: vec![crate::usage::Window { label: "5h".into(), used_percent: 99.5, resets_at: 999, group: None }],
            },
        ]);
        let next = router::route(&prof, &router::default_rules(), &av, &[]).unwrap();
        assert_eq!((next.agent.as_str(), next.account_id.as_str()), ("codex", "codex-default"));
        assert!(next.reason.contains("pominięto") && next.reason.contains("wykorzystany limit konta"), "{}", next.reason);

        // For a Quick prompt with all Claude accounts spent, Auto picks Antigravity.
        let quick = router::Profile { kind: router::Kind::Quick, size: router::Size::Small, needs_tools: false, needs_vision: false };
        let quick_d = router::route(&quick, &router::default_rules(), &av, &[]).unwrap();
        assert_eq!((quick_d.agent.as_str(), quick_d.account_id.as_str()), ("agy", "agy-default"));
    }

    #[test]
    fn runtime_cooldown_skips_spent_accounts_and_falls_through_to_next_provider() {
        let _turn = own_cooldowns();
        let acc1 = "claude-rt-cooldown-test-1";
        let acc2 = "claude-rt-cooldown-test-2";
        let mut av = Availability {
            installed: ["claude".into(), "codex".into(), "agy".into()].into(),
            accounts: [
                ("claude".into(), vec![acc1.into(), acc2.into()]),
                ("codex".into(), vec!["codex-rt-cooldown-test".into()]),
            ].into(),
            spent: BTreeMap::new(),
        };
        // The cooldowns are one map for the process, and other tests put whole agents in it.
        let apply = |av: &mut Availability| {
            apply_runtime_spent(av);
            av.spent.retain(|key, _| key.contains("rt-cooldown-test"));
        };
        mark_runtime_spent("claude", acc1, "limit tygodniowy", 60);
        apply(&mut av);
        let prof = router::Profile { kind: router::Kind::Code, size: router::Size::Large, needs_tools: true, needs_vision: false };
        let d1 = router::route(&prof, &router::default_rules(), &av, &[]).unwrap();
        assert_eq!((d1.agent.as_str(), d1.account_id.as_str()), ("claude", acc2));
        assert!(d1.reason.contains("pominięto") && d1.reason.contains(acc1), "{}", d1.reason);

        mark_runtime_spent("claude", acc2, "limit tygodniowy", 60);
        apply(&mut av);
        let d2 = router::route(&prof, &router::default_rules(), &av, &[]).unwrap();
        assert_eq!((d2.agent.as_str(), d2.account_id.as_str()), ("codex", "codex-rt-cooldown-test"));
    }

    #[test]
    fn asking_again_does_not_make_a_cooldown_longer() {
        let _turn = own_cooldowns();
        let key = "account:claude-rt-once".to_string();
        let until = || runtime_spent_map().lock().unwrap_or_else(|e| e.into_inner()).get(&key).map(|entry| entry.until);
        record_excluded_cooldown(std::slice::from_ref(&key));
        let first = until().expect("a refusal is kept");
        std::thread::sleep(Duration::from_millis(5));
        record_excluded_cooldown(std::slice::from_ref(&key));
        assert_eq!(until(), Some(first));
    }

    #[test]
    fn an_answer_of_the_account_ends_the_cooldown_of_a_refusal_before_it() {
        let _turn = own_cooldowns();
        let now = chrono::Utc::now().timestamp();
        let kept = || runtime_spent_map().lock().unwrap_or_else(|e| e.into_inner()).keys().cloned().collect::<Vec<_>>();
        for (agent, account) in [("claude", "claude-rt-room"), ("claude", "claude-rt-other"), ("claude", "")] { mark_runtime_spent(agent, account, "limit", 60); }
        has_room("claude", "claude-rt-room", true, now - 60);
        assert_eq!(kept().len(), 3, "the answer is older than the refusal");
        has_room("claude", "claude-rt-room", false, now + 60);
        assert_eq!(kept(), ["account:claude-rt-other", "claude"]);
        has_room("claude", "claude-rt-room", true, now + 60);
        assert_eq!(kept(), ["account:claude-rt-other"]);
    }

    #[test]
    fn an_account_is_free_again_once_nothing_says_that_it_is_spent() {
        let mut av = Availability {
            accounts: [("claude".into(), vec!["claude-default".into(), "firma2".into()])].into(),
            spent: [("account:claude-default".into(), "limit 5h wyczerpany do 23.12 18:00".into())].into(),
            ..Default::default()
        };
        assert_eq!(limited(&av, "claude", "", "opus").as_deref(), Some("limit 5h wyczerpany do 23.12 18:00"), "no account means the default one");
        assert_eq!(limited(&av, "claude", "firma2", "opus"), None);
        av.spent.clear();
        assert_eq!(limited(&av, "claude", "claude-default", "opus"), None);
        av.spent.insert("agy/gemini".into(), "7d window full".into());
        assert!(limited(&av, "agy", "agy-default", "gemini-4-neon").is_some());
    }

    #[test]
    fn manual_bot_auto_failover_switches_account_then_fallback_agent_then_auto() {
        let dir = tempfile::tempdir().unwrap();
        let acc1 = "claude-fo-chain-1";
        let acc2 = "claude-fo-chain-2";
        let codex_acc = "codex-fo-chain-1";
        let agy_acc = "agy-fo-chain-1";
        let mut spec = crate::automations::BotSpec::default();
        spec.agent = "claude".into();
        spec.model = "sonnet".into();
        spec.prompt = "Sprawdź kod i raportuj".into();
        spec.auto_failover = true;
        spec.fallback_agent = "codex".into();
        spec.fallback_model = "gpt-test".into();
        spec.fallback_effort = "high".into();
        spec.permissions.mode = crate::automations::PermissionMode::Read;
        let req = crate::automations::RunRequest {
            bot: crate::automations::Bot { id: "fo-chain".into(), created_ms: 0, spec, consecutive_empty_runs: 0, pause_reason: None, waiting_limit: None },
            memory: "Initial memory".into(),
            trigger: "schedule".into(),
            event_data: None, tasks: vec![],
        };
        let av = Availability {
            installed: ["claude".into(), "codex".into(), "agy".into()].into(),
            accounts: [
                ("claude".into(), vec![acc1.into(), acc2.into()]),
                ("codex".into(), vec![codex_acc.into()]),
                ("agy".into(), vec![agy_acc.into()]),
            ].into(),
            spent: BTreeMap::new(),
        };
        let mut seen = vec![];
        let result = execute_with(dir.path(), &req, &av, |next, _| {
            assert_eq!(next.bot.spec.permissions, req.bot.spec.permissions);
            assert_eq!(next.bot.spec.triggers, req.bot.spec.triggers);
            assert_eq!(next.bot.spec.prompt, req.bot.spec.prompt);
            let idx = seen.len();
            if idx == 0 {
                assert!(!next.memory.contains("Poprzednia próba osiągnęła limit dostawcy"));
            } else {
                assert!(next.memory.contains("Poprzednia próba osiągnęła limit dostawcy"));
            }
            seen.push((
                next.bot.spec.agent.clone(),
                next.bot.spec.model.clone(),
                next.bot.spec.effort.clone(),
                next.bot.spec.account_id.clone(),
            ));
            if idx < 3 {
                Attempt { tokens: 5, error: Some("429 rate limit exceeded".into()), ..Default::default() }
            } else {
                Attempt { tokens: 20, text: "recovered via agy".into(), ..Default::default() }
            }
        }).unwrap();

        assert_eq!(
            seen,
            vec![
                ("claude".into(), "sonnet".into(), "".into(), "".into()),
                ("claude".into(), "sonnet".into(), "".into(), acc2.into()),
                ("codex".into(), "gpt-test".into(), "high".into(), codex_acc.into()),
                ("agy".into(), "".into(), "".into(), agy_acc.into()),
            ]
        );
        assert!(result.contains(&format!("Failover: przełączono na konto {acc2}")), "{result}");
        assert!(result.contains("Failover: zapasowy model codex"), "{result}");
        assert!(result.contains("Failover Auto:"), "{result}");
        assert!(result.contains("recovered via agy"), "{result}");

        let mut map = runtime_spent_map().lock().unwrap_or_else(|e| e.into_inner());
        for k in [acc1, acc2, codex_acc, agy_acc] {
            map.remove(&format!("account:{k}"));
        }
    }

    #[test]
    fn manual_bot_explicit_fallback_without_auto_failover_and_non_limit_errors() {
        let dir = tempfile::tempdir().unwrap();
        let acc1 = "claude-exp-fb-1";
        let acc2 = "claude-exp-fb-2";
        let codex_acc = "codex-exp-fb-1";
        let mut spec = crate::automations::BotSpec::default();
        spec.agent = "claude".into();
        spec.auto_failover = false;
        spec.fallback_agent = "codex".into();
        spec.fallback_model = "o3".into();
        let req = crate::automations::RunRequest {
            bot: crate::automations::Bot { id: "exp-fb".into(), created_ms: 0, spec, consecutive_empty_runs: 0, pause_reason: None, waiting_limit: None },
            memory: String::new(),
            trigger: "manual".into(),
            event_data: None, tasks: vec![],
        };
        let av = Availability {
            installed: ["claude".into(), "codex".into(), "agy".into()].into(),
            accounts: [
                ("claude".into(), vec![acc1.into(), acc2.into()]),
                ("codex".into(), vec![codex_acc.into()]),
                ("agy".into(), vec!["agy-exp-fb-1".into()]),
            ].into(),
            spent: BTreeMap::new(),
        };

        // Both primary and explicit fallback hit limits -> stops cleanly without auto_failover to agy.
        let mut calls = vec![];
        let err = execute_with(dir.path(), &req, &av, |next, _| {
            calls.push((next.bot.spec.agent.clone(), next.bot.spec.account_id.clone()));
            Attempt { tokens: 1, error: Some("usage limit reached".into()), ..Default::default() }
        }).unwrap_err();
        assert_eq!(
            calls,
            vec![("claude".into(), "".into()), ("codex".into(), codex_acc.into())]
        );
        assert!(err.contains("Wybór ręczny") && err.contains("Failover: zapasowy model codex"), "{err}");

        // Non-limit error does not trigger failover.
        let mut non_limit_calls = 0;
        let err2 = execute_with(dir.path(), &req, &av, |_, _| {
            non_limit_calls += 1;
            Attempt { tokens: 1, error: Some("syntax error".into()), ..Default::default() }
        }).unwrap_err();
        assert_eq!(non_limit_calls, 1);
        assert!(err2.contains("syntax error"), "{err2}");

        let mut map = runtime_spent_map().lock().unwrap_or_else(|e| e.into_inner());
        for k in [acc1, acc2, codex_acc] {
            map.remove(&format!("account:{k}"));
        }
    }

    #[test]
    fn manual_bot_with_auto_fallback_agent_resolves_via_router() {
        let dir = tempfile::tempdir().unwrap();
        let acc = "claude-auto-fb-1";
        let codex_acc = "codex-auto-fb-1";
        let mut spec = crate::automations::BotSpec::default();
        spec.agent = "claude".into();
        spec.auto_failover = false;
        spec.fallback_agent = "auto".into();
        spec.prompt = "Napraw błąd w module".into();
        let req = crate::automations::RunRequest {
            bot: crate::automations::Bot { id: "auto-fb".into(), created_ms: 0, spec, consecutive_empty_runs: 0, pause_reason: None, waiting_limit: None },
            memory: String::new(),
            trigger: "manual".into(),
            event_data: None, tasks: vec![],
        };
        let av = Availability {
            installed: ["claude".into(), "codex".into()].into(),
            accounts: [
                ("claude".into(), vec![acc.into()]),
                ("codex".into(), vec![codex_acc.into()]),
            ].into(),
            spent: BTreeMap::new(),
        };
        let mut agents = vec![];
        let out = execute_with(dir.path(), &req, &av, |next, _| {
            agents.push(next.bot.spec.agent.clone());
            if agents.len() == 1 {
                Attempt { tokens: 2, error: Some("Too Many Requests 429".into()), ..Default::default() }
            } else {
                Attempt { tokens: 10, text: "fixed by codex".into(), ..Default::default() }
            }
        }).unwrap();
        assert_eq!(agents, vec!["claude", "codex"]);
        assert!(out.contains("Failover Auto:") && out.contains("fixed by codex"), "{out}");

        let mut map = runtime_spent_map().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&format!("account:{acc}"));
        map.remove(&format!("account:{codex_acc}"));
    }

    #[test]
    fn strip_paid_accounts_never_routes_auto_to_api_key_accounts() {
        let mut av = Availability {
            installed: ["claude".into(), "agy".into()].into(),
            accounts: [
                ("claude".into(), vec!["claude-default".into(), "claude-api-paid".into()]),
                ("agy".into(), vec!["agy-default".into()]),
            ].into(),
            spent: [("account:claude-default".into(), "limit 5h".into())].into(),
        };
        let accounts = vec![
            crate::accounts::Account {
                id: "claude-default".into(), agent: "claude".into(), name: "Domyślne".into(),
                dir: "/.claude".into(), builtin: true, is_default: true, api_provider: None, api_model: None,
            },
            crate::accounts::Account {
                id: "claude-api-paid".into(), agent: "claude".into(), name: "Klucz API".into(),
                dir: String::new(), builtin: false, is_default: false,
                api_provider: Some(crate::accounts::api_keys::Provider::Anthropic), api_model: None,
            },
            crate::accounts::Account {
                id: "agy-default".into(), agent: "agy".into(), name: "Antigravity".into(),
                dir: String::new(), builtin: true, is_default: true, api_provider: None, api_model: None,
            },
        ];
        strip_paid_accounts(&mut av, &accounts);
        let prof = router::Profile { kind: router::Kind::Code, size: router::Size::Medium, needs_tools: true, needs_vision: false };
        let d = router::route(&prof, &router::default_rules(), &av, &[]).unwrap();
        assert_eq!(d.agent, "agy");
        assert_ne!(d.account_id, "claude-api-paid");
    }
}
