//! Which agent, model and effort suit work that one session gives to another, and whether a session still suits a
//! further task. The rules and limits are those of Auto (`router`, `routing_runtime`); what a model costs and holds
//! comes from the window, which has the models of the agents and their benchmarks.

use crate::layout::Layout;
use crate::router::{self, Availability, Decision, Profile, Rule, Size};
use crate::accounts::{AccountUsage, Whose};
use crate::usage::{self, Window};
use crate::{accounts, phone_host, routing_runtime, spent};
use serde::Deserialize;
use std::path::Path;
use tauri::AppHandle;

/// Above this share of the window a further task gets a fresh session.
const FULL_PERCENT: u64 = 80;
/// From here on a model that has to read the whole conversation again is worth a word.
const LONG_TOKENS: u64 = 20_000;

/// What Desk takes for a task when nobody named a model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Suggestion {
    pub agent: String,
    pub account: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub reason: String,
}

/// What the window knows of a model (`modelFit.ts`). Everything may be unknown.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Rate {
    pub model: String,
    pub name: String,
    pub effort: Option<String>,
    pub window: Option<u64>,
    pub price_in: Option<f64>,
    pub price_out: Option<f64>,
    pub source: String,
    pub at: Option<i64>,
}

/// The chat of a session before a further task.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Talk {
    pub agent: String,
    pub model: String,
    pub name: String,
    /// Desk chose the model, nobody has picked another since.
    pub by_desk: bool,
    pub better: Option<Better>,
    pub context_used: Option<u64>,
    pub window: Option<u64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub(crate) struct Better {
    pub model: String,
    pub name: String,
    /// The effort that goes with it, "" for none in particular. Added here, the window does not know it.
    pub effort: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Advice {
    Fits,
    ChangeModel,
    Fresh,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fit {
    pub advice: Advice,
    pub why: String,
}

impl Fit {
    pub(crate) fn fits(why: impl Into<String>) -> Self {
        Fit { advice: Advice::Fits, why: why.into() }
    }
}

/// How the router calls an agent of Desk.
fn routed(agent: &str) -> &str {
    if agent == "antigravity" { "agy" } else { agent }
}

/// Whose account work belongs to, by agent.
type Own<'a> = &'a dyn Fn(&str) -> Option<(String, Whose)>;

/// What decides on the account of a delegated session.
struct Money<'a> {
    /// Named by the lead: it is taken whatever is known about it.
    named: Option<&'a str>,
    own: Own<'a>,
    /// The owner lets Desk switch accounts at a limit.
    switch: bool,
    /// Paid for by use: never taken on Desk's own accord.
    paid: &'a dyn Fn(&str) -> bool,
    /// Its limit was read and has room.
    free: &'a dyn Fn(&str) -> bool,
}

/// The rules for this work, one for each account that may do it, the best first. A rule of Auto says which agent and
/// model; its account counts only after the one of the lead or the project. Another account of the same agent comes in
/// when the limit of that one is known to be used up, and one whose limit nobody knows comes after everything else.
fn rules_for(rules: &[Rule], agent: Option<&str>, av: &Availability, money: &Money) -> Vec<Rule> {
    let (mut first, mut unknown) = (vec![], vec![]);
    // OpenCode has no provider of its own: where the work would go is not known, so Desk does not send it there.
    for r in rules.iter().filter(|r| agent.is_none_or(|a| a == r.agent)).filter(|r| r.agent != "opencode" || agent.is_some()) {
        let on = |id: &str| Rule { account_id: id.into(), ..r.clone() };
        if let Some(id) = money.named {
            first.push(on(id));
            continue;
        }
        let Some((own, whose)) = (money.own)(&r.agent) else {
            // Nobody's account: any of the agent's own that costs nothing by use, the one of the rule first.
            let all = av.accounts.get(&r.agent).map(Vec::as_slice).unwrap_or_default();
            if all.is_empty() { first.push(r.clone()); }
            let mut ids: Vec<&str> = all.iter().map(String::as_str).filter(|id| !(money.paid)(id)).collect();
            ids.sort_by_key(|id| *id != r.account_id);
            first.extend(ids.into_iter().map(on));
            continue;
        };
        let there: Vec<&str> = av.accounts.get(&r.agent).into_iter().flatten().map(String::as_str).filter(|id| *id == own || !(money.paid)(id)).collect();
        let of_rule = Some(r.account_id.as_str()).filter(|id| there.contains(id));
        let rest = there.iter().copied().filter(|_| money.switch);
        let mut others: Vec<&str> = vec![];
        for id in of_rule.into_iter().chain(rest) {
            if id != own && !others.contains(&id) { others.push(id); }
        }
        let known = |id: &str| (money.free)(id) && av.account_spent(id, &r.model).is_none();
        if whose != Whose::Default {
            first.push(on(&own));
            if av.account_spent(&own, &r.model).is_none() { continue; }
            let (free, dark): (Vec<&str>, Vec<&str>) = others.into_iter().partition(|id| known(id));
            first.extend(free.into_iter().map(on));
            unknown.extend(dark.into_iter().map(on));
        } else {
            // Nobody chose an account: the one of the rule, then the agent's own, but known room goes first.
            let at = usize::from(of_rule.is_some_and(|id| id != own));
            others.insert(at, &own);
            let (free, dark): (Vec<&str>, Vec<&str>) = others.into_iter().partition(|id| known(id));
            let main = |id: &str| id == own || Some(id) == of_rule;
            first.extend(free.into_iter().chain(dark.iter().copied().filter(|id| main(id))).map(on));
            unknown.extend(dark.into_iter().filter(|id| !main(id)).map(on));
        }
    }
    first.extend(unknown);
    first
}

/// An account that the lead named is not questioned: what is known of its limit does not stop it.
fn whatever_its_limit(av: &Availability, named: Option<&str>) -> Availability {
    let mut av = av.clone();
    if let Some(id) = named {
        let whole = format!("account:{id}");
        let agents: Vec<String> = av.accounts.iter().filter(|(_, ids)| ids.iter().any(|i| i == id)).map(|(agent, _)| agent.clone()).collect();
        av.spent.retain(|key, _| *key != whole && !key.starts_with(&format!("{whole}/")) && !agents.contains(key));
    }
    av
}

/// Why this account. `rule`: the account that the rule of Auto names, when it names one.
fn account_why(d: &Decision, rule: &str, av: &Availability, money: &Money) -> String {
    let id = d.account_id.as_str();
    let spent = |id: &str| av.account_spent(id, &d.model);
    if money.named.is_some() {
        return format!("konto {id} (wskazane){}", spent(id).map(|why| format!(", uwaga: {why}")).unwrap_or_default());
    }
    let room = if (money.free)(id) { "ma wolne miejsce" } else { "limit nieznany" };
    let Some((own, whose)) = (money.own)(&d.agent) else { return format!("konto {id}") };
    let of = match whose { Whose::Lead => "konto Kierownika", Whose::Project => "konto projektu", Whose::Default => "domyślne konto agenta" };
    if id != own {
        return match spent(&own) {
            Some(why) => format!("konto {id} ({room}), bo {of} {own} odpada: {why}"),
            None if id == rule => format!("konto {id} z reguły Auto ({room})"),
            None => format!("konto {id} ({room}), bo limit konta {own} jest nieznany"),
        };
    }
    let instead = if rule.is_empty() || rule == own { String::new() } else {
        match spent(rule) {
            Some(why) => format!("; reguła Auto wskazuje {rule}, ale tam {why}"),
            None if whose == Whose::Default => format!("; reguła Auto wskazuje {rule}, ale jego limit jest nieznany"),
            None => format!("; reguła Auto wskazuje {rule}, ale {of} ma pierwszeństwo"),
        }
    };
    format!("konto {own}: {of} ({room}){instead}")
}

/// The owner's setting. The default, low, rises for a big task, as the rules of Auto say.
fn effort_for(setting: &str, size: Size, rule: &str) -> String {
    match (setting, size) {
        ("low", Size::Large) if rule.is_empty() => "high".into(),
        ("low", Size::Large) => rule.into(),
        _ => setting.into(),
    }
}

fn thousands(tokens: u64) -> String {
    format!("{} tys. tokenów", (tokens + 500) / 1000)
}

fn limits(windows: Option<&[Window]>) -> String {
    match windows {
        Some(all) if !all.is_empty() => format!("limit konta wykorzystany: {}", all.iter().map(|w| format!("{} {:.0}%", w.name(), w.used_percent)).collect::<Vec<_>>().join(", ")),
        _ => "wykorzystanie limitu konta nieznane".into(),
    }
}

/// What the lead chose by itself: it is called so, and an effort is said as it is, not as the nearest that the model has.
#[derive(Clone, Copy, Default)]
struct Named {
    agent: bool,
    effort: bool,
}

/// Why this agent, model and effort, with what they cost. What is not known is called so.
fn explain(d: &Decision, picked: bool, effort: &str, named: Named, rate: Option<&Rate>, api: bool, windows: Option<&[Window]>) -> String {
    let mut parts = vec![d.reason.clone()];
    if named.agent { parts.push(format!("agent {} (wskazany)", d.agent)); }
    let source = |r: &Rate| {
        let day = r.at.and_then(chrono::DateTime::from_timestamp_millis).map_or("dane wbudowane w Deska".into(), |t| t.format("%Y-%m-%d").to_string());
        format!("{}, {day}", r.source)
    };
    match rate {
        Some(r) if picked => parts.push(format!("model {}: {} ({})", r.name, if d.reason.contains("duże zadanie") { "najmocniejszy tego agenta" } else { "najtańszy, który wystarczy" }, source(r))),
        None if d.model.is_empty() => parts.push("model domyślny agenta".into()),
        _ => {}
    }
    let level = rate.map_or(Some(effort), |r| r.effort.as_deref()).filter(|e| !e.is_empty());
    parts.push(if named.effort { format!("wysiłek {effort} (wskazany)") } else { level.map_or("wysiłek: bez wyboru".into(), |e| format!("wysiłek {e}")) });
    parts.push(if !api { format!("koszt: abonament, {}", limits(windows)) } else {
        match rate.and_then(|r| Some((r, r.price_in?, r.price_out?))) {
            Some((r, input, output)) => format!("koszt: ${input} / ${output} za 1 mln tokenów wejścia / wyjścia ({})", source(r)),
            None => "koszt: konto API, cena nieznana".into(),
        }
    });
    parts.push(rate.and_then(|r| r.window).map_or("okno modelu nieznane".into(), |w| format!("okno {}", thousands(w))));
    parts.join("; ")
}

/// Whether a session still suits a further task. `spent`: why its account cannot take work now.
pub(crate) fn fit(now: &Talk, p: &Profile, task: &str, spent: Option<&str>, windows: Option<&[Window]>) -> Fit {
    let fresh = |why: String| Fit { advice: Advice::Fresh, why };
    if let Some(why) = spent {
        return fresh(format!("{why}: tu praca by stanęła, otwórz sesję u innego agenta albo na innym koncie"));
    }
    if p.needs_vision && !router::sees_images(routed(&now.agent)) {
        return fresh(format!("zadanie ma obrazy, a {} ich nie czyta", now.agent));
    }
    let context = match (now.context_used, now.window) {
        (Some(used), Some(window)) if window > 0 => {
            let percent = used * 100 / window;
            if (used + router::estimate_tokens(task)) * 100 / window >= FULL_PERCENT {
                return fresh(format!("kontekst prawie pełny: {percent}% ({} z {})", thousands(used), thousands(window)));
            }
            format!("kontekst {percent}%")
        }
        (Some(used), _) => format!("kontekst {}, okno modelu nieznane", thousands(used)),
        _ => "zajętość kontekstu nieznana".into(),
    };
    let again = now.context_used.filter(|used| *used >= LONG_TOKENS);
    if let Some(better) = now.better.as_ref().filter(|_| now.by_desk && p.size == Size::Large) {
        let cost = again.map(|used| format!("; nowy model przeczyta rozmowę od nowa ({}), bo pamięć podręczna przepada", thousands(used))).unwrap_or_default();
        let effort = if better.effort.is_empty() { String::new() } else { format!(", effort {}", better.effort) };
        return Fit { advice: Advice::ChangeModel, why: format!("duże zadanie, a pracuje tu {}; zmień model na {} ({}{effort}){cost}", now.name, better.name, better.model) };
    }
    let model = if now.by_desk { format!("model {}", now.name) } else { format!("model {} (wskazany)", now.name) };
    let stays = if again.is_some() && p.size == Size::Small { "; zmiana na tańszy się nie opłaca, bo przeczytałby całą rozmowę od nowa" } else { "" };
    Fit::fits(format!("{model}, {context}, {}{stays}", limits(windows)))
}

fn windows_of(support: &Path, agent: &str, account: Option<&str>) -> Option<Vec<Window>> {
    let rows = accounts::usage(support, &crate::env::home(), &support.join("state"), &[agent.to_string()]);
    rows.into_iter().find(|u| u.agent == agent && account.is_none_or(|id| id == u.account_id)).map(|u| u.windows)
}

fn is_api(support: &Path, account: Option<&str>) -> bool {
    accounts::list(support, &crate::env::home()).iter().any(|a| Some(a.id.as_str()) == account && a.api_provider.is_some())
}

/// Why the owner has to agree before a Manager gives work to this account. `named`: the Manager chose it by itself;
/// otherwise Desk took it by the owner's own settings. `allowed`: the accounts of the Manager and of the project.
/// `free`: agents that cost nothing by the owner's word; it does not cover the accounts Desk knows, which have limits.
pub(crate) fn why_ask(all: &[accounts::Account], agent: &str, account: Option<&str>, named: bool, allowed: &[&str], free: &[String]) -> Option<String> {
    // Any other agent works by a key or a provider of its own, and Desk does not know what that costs.
    if !matches!(routed(agent), "claude" | "codex" | "gemini" | "agy") {
        // A named account is somebody's: the word of the owner was about the agent as it is set up. Without one the
        // default works, and a paid key there is a question all the same.
        let paid = all.iter().any(|a| routed(&a.agent) == routed(agent) && a.is_default && a.api_provider.is_some());
        if account.is_none() && !paid && free.iter().any(|id| id == agent) { return None; }
        return Some(tr!(format!("nie wiadomo, kto płaci za pracę agenta {agent}"), format!("it is not known who pays for the work of {agent}")));
    }
    let known = all.iter().filter(|a| routed(&a.agent) == routed(agent)).find(|a| account.map_or(a.is_default, |id| a.id == id));
    match (known, account) {
        (Some(a), _) if a.api_provider.is_some() => Some(tr!(format!("konto {} to płatny klucz API", a.id), format!("account {} is a paid API key", a.id))),
        (None, Some(id)) => Some(tr!(format!("konto {id} jest nieznane"), format!("account {id} is not known"))),
        (_, Some(id)) if named && !allowed.contains(&id) => {
            Some(tr!(format!("konto {id} nie jest ani Kierownika, ani projektu"), format!("account {id} is neither the Manager's nor the project's")))
        }
        _ => None,
    }
}

#[cfg(test)]
pub(crate) fn fixture_accounts() -> Vec<accounts::Account> {
    use accounts::api_keys::Provider;
    [("claude-default", "claude", true, None), ("obce", "claude", false, None), ("klucz", "claude", false, Some(Provider::Anthropic)), ("codex-default", "codex", true, None)]
        .map(|(id, agent, is_default, api_provider)| accounts::Account {
            id: id.into(), agent: agent.into(), name: id.into(), dir: String::new(), builtin: is_default, is_default, api_provider, api_model: None,
        })
        .into()
}

fn readings(support: &Path) -> Vec<AccountUsage> {
    accounts::usage(support, &crate::env::home(), &support.join("state"), &["claude".to_string(), "codex".to_string(), "agy".to_string()])
}

fn has_room(readings: &[AccountUsage], id: &str) -> bool {
    readings.iter().any(|u| u.account_id == id && !u.windows.is_empty() && usage::deciding(&u.windows).iter().all(|w| w.used_percent < router::SPENT_PERCENT))
}

/// Which account to name instead of the ones that are used up: those with known room, the freest first, those of `agent`
/// before the others.
fn advice(readings: &[AccountUsage], agent: Option<&str>, spent: &[spent::Spent]) -> String {
    let used = |u: &AccountUsage| usage::deciding(&u.windows).iter().map(|w| w.used_percent).fold(0.0, f64::max);
    let mut free: Vec<&AccountUsage> = readings.iter().filter(|u| has_room(readings, &u.account_id)).collect();
    free.sort_by(|a, b| (agent.is_some_and(|x| x != a.agent)).cmp(&agent.is_some_and(|x| x != b.agent)).then(used(a).total_cmp(&used(b))));
    if let Some(best) = free.first() {
        let row = |u: &AccountUsage| format!("{} ({}, zajęte {})", u.account_id, u.agent, u.windows.iter().map(|w| format!("{} {:.0}%", w.name(), w.used_percent)).collect::<Vec<_>>().join(", "));
        return format!("Use account \"{}\" with agent \"{}\". Accounts with room: {}", best.account_id, best.agent, free.iter().map(|u| row(u)).collect::<Vec<_>>().join("; "));
    }
    let back = spent.iter().filter(|s| s.model.is_none()).map(|s| (s.until, &s.account)).min();
    let soon = back.map(|(until, id)| format!("; the first to come back is {id} at {}", spent::when(until))).unwrap_or_default();
    format!("Desk knows of no account with room now{soon}. Ask the owner which one to use")
}

/// `advice` with what is known now.
pub(crate) fn advice_now(agent: Option<&str>) -> String {
    let support = crate::env::support_dir();
    advice(&readings(&support), agent, &spent::current(&support))
}

fn refused(why: &str, agent: Option<&str>) -> String {
    format!("nothing was opened: {why}. {}, and repeat open_session with the same task", advice_now(agent))
}

/// The account of a delegated session and why this one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Payer {
    pub account: String,
    pub why: String,
}

/// The account for a task whose agent and model the lead named, but not the account. `Ok(None)`: this agent has none.
pub(crate) fn payer(layout: &Layout, agent: &str, model: &str, own: Own) -> Result<Option<Payer>, String> {
    let Some((mine, _)) = own(agent) else { return Ok(None) };
    if !matches!(agent, "claude" | "codex") { return Ok(Some(Payer { why: format!("konto {mine}"), account: mine })); }
    let support = crate::env::support_dir();
    let (av, read) = (routing_runtime::current_availability(&[agent]), readings(&support));
    let (paid, free) = (|id: &str| is_api(&support, Some(id)), |id: &str| has_room(&read, id));
    let money = Money { named: None, own, switch: layout.auto_switch_accounts, paid: &paid, free: &free };
    let rule = Rule { agent: agent.into(), model: model.into(), ..Rule::default() };
    let d = decide(&[rule], &Profile::default(), None, &av, &money).map_err(|why| refused(&why, Some(agent)))?;
    Ok(d.map(|d| Payer { why: account_why(&d, "", &av, &money), account: d.account_id }))
}

/// The choice by the rules of Auto, with the reason for the account. `Ok(None)`: no rule is about this agent.
fn decide(all: &[Rule], p: &Profile, agent: Option<&str>, av: &Availability, money: &Money) -> Result<Option<Decision>, String> {
    let mut rules = rules_for(all, agent, av, money);
    if let Some(id) = money.named {
        // An account named without an agent leaves only the agent it belongs to.
        rules.retain(|r| av.accounts.get(&r.agent).is_some_and(|ids| ids.iter().any(|i| i == id)));
    }
    if rules.is_empty() { return Ok(None); }
    let mut d = router::route(p, &rules, &whatever_its_limit(av, money.named), &[])?;
    if !d.account_id.is_empty() {
        let rule = all.iter().find(|r| r.matches(p) && (&r.agent, &r.model) == (&d.agent, &d.model)).map_or("", |r| &r.account_id);
        d.reason = format!("{}; {}", d.reason, account_why(&d, rule, av, money));
    }
    Ok(Some(d))
}

/// Agent, account, model and effort for a task without a model; an effort that was named stays. `Ok(None)`: the rules say
/// nothing about this agent.
pub(crate) fn suggest(
    app: &AppHandle, layout: &Layout, agent: Option<&str>, account: Option<&str>, named_effort: Option<&str>, own: Own, task: &str,
) -> Result<Option<Suggestion>, String> {
    let support = crate::env::support_dir();
    // Without the older command "gemini" is Antigravity.
    let wanted = agent.map(|a| if a == "gemini" && crate::agents::which("gemini").is_none() { "agy" } else { routed(a) });
    if wanted.is_some_and(|a| !matches!(a, "claude" | "codex" | "gemini" | "agy" | "opencode")) { return Ok(None); }
    let av = routing_runtime::current_availability(&wanted.map_or(vec!["claude", "codex", "gemini", "agy"], |a| vec![a]));
    let read = readings(&support);
    let (paid, free) = (|id: &str| is_api(&support, Some(id)), |id: &str| has_room(&read, id));
    let money = Money { named: account, own, switch: layout.auto_switch_accounts, paid: &paid, free: &free };
    let p = router::profile_from_prompt(task);
    let Some(d) = decide(&router::load(&support)?.rules, &p, wanted, &av, &money).map_err(|why| refused(&why, agent))? else { return Ok(None) };
    let account = Some(d.account_id.clone()).filter(|id| !id.is_empty());
    let api = is_api(&support, account.as_deref());
    let effort = named_effort.map_or_else(|| effort_for(&layout.delegated_effort, p.size, &d.effort), String::from);
    // An API account has its own model, which the rules for subscriptions do not know.
    let rate = if api { None } else { phone_host::rate(app, &d.agent, &d.model, &effort, p.size) };
    let picked = d.model.is_empty();
    let model = match &rate {
        _ if api => None,
        Some(r) => Some(r.model.clone()),
        None => Some(d.model.clone()),
    }.filter(|m| !m.is_empty());
    let windows = windows_of(&support, &d.agent, account.as_deref());
    Ok(Some(Suggestion {
        agent: agent.map(String::from).unwrap_or_else(|| if d.agent == "agy" { "antigravity".into() } else { d.agent.clone() }),
        reason: explain(&d, picked && !api, &effort, Named { agent: agent.is_some(), effort: named_effort.is_some() }, rate.as_ref(), api, windows.as_deref()),
        // Antigravity signs in by itself and takes no account.
        account: account.filter(|_| d.agent != "agy"),
        model,
        effort: Some(effort).filter(|e| !e.is_empty()),
    }))
}

/// `suggest`, once it has been used, for the history of Auto.
pub(crate) fn remember(slug: &str, s: &Suggestion) {
    let d = Decision {
        agent: s.agent.clone(), account_id: s.account.clone().unwrap_or_default(), model: s.model.clone().unwrap_or_default(),
        effort: s.effort.clone().unwrap_or_default(), reason: s.reason.clone(), skipped: vec![],
    };
    if let Err(e) = router::record(&crate::env::support_dir(), slug, &d, chrono::Utc::now().timestamp_millis()) {
        eprintln!("delegation: {slug} is not in the history of Auto: {e}");
    }
}

/// `fit` for an open session.
pub(crate) fn fit_session(app: &AppHandle, slug: &str, task: &str) -> Fit {
    let p = router::profile_from_prompt(task);
    let Some((agent, account)) = phone_host::chat_agent(app, slug) else {
        return Fit::fits("sesja pracuje w terminalu: jej model i zajętość kontekstu są nieznane");
    };
    let support = crate::env::support_dir();
    let rule = router::load(&support).ok().and_then(|s| s.rules.into_iter().find(|r| r.agent == routed(&agent) && r.matches(&p))).unwrap_or_default();
    let Some(mut now) = phone_host::fit(app, slug, p.size, &rule.model) else {
        return Fit::fits("stan tej rozmowy jest nieznany");
    };
    if let Some(better) = &mut now.better {
        let setting = crate::layout::load(&crate::layout::desk2_path(&support)).delegated_effort;
        better.effort = effort_for(&setting, p.size, &rule.effort);
    }
    let av = routing_runtime::current_availability(&[routed(&agent)]);
    let account = account.or_else(|| av.accounts.get(routed(&agent)).and_then(|ids| ids.first().cloned()));
    let spent = account.as_ref().and_then(|id| av.spent.get(&format!("account:{id}"))).or_else(|| av.spent_reason(routed(&agent), &now.model));
    let windows = windows_of(&support, routed(&agent), account.as_deref());
    fit(&now, &p, task, spent.map(String::as_str), windows.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    const BIG: &str = "Przebuduj cały projekt: architektura modułu płatności od zera, wszystkie pliki, z testami";
    const SMALL: &str = "Napraw literówkę w nagłówku";

    fn availability(spent: &[(&str, &str)]) -> Availability {
        Availability {
            installed: ["claude", "codex", "agy", "opencode"].map(String::from).into(),
            accounts: BTreeMap::from([("claude".into(), vec!["claude-default".into(), "firma2".into(), "klucz".into()]), ("codex".into(), vec!["codex-default".into()])]),
            spent: spent.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
        }
    }

    /// What is known of the accounts when the lead gives a task away.
    struct Case<'a> {
        rules: Vec<Rule>,
        agent: Option<&'a str>,
        named: Option<&'a str>,
        own: (&'a str, Whose),
        switch: bool,
        spent: &'a [(&'a str, &'a str)],
        free: &'a [&'a str],
    }

    impl Default for Case<'_> {
        fn default() -> Self {
            Case { rules: router::default_rules(), agent: None, named: None, own: ("claude-default", Whose::Lead), switch: false, spent: &[], free: &[] }
        }
    }

    impl Case<'_> {
        fn choose(&self, task: &str) -> Result<Decision, String> {
            let own = |a: &str| match a { "claude" => Some((self.own.0.to_string(), self.own.1)), "codex" => Some(("codex-default".into(), Whose::Default)), _ => None };
            let money = Money { named: self.named, own: &own, switch: self.switch, paid: &|id| id == "klucz", free: &|id| self.free.contains(&id) };
            decide(&self.rules, &router::profile_from_prompt(task), self.agent, &availability(self.spent), &money).map(Option::unwrap)
        }

        fn account(&self) -> String {
            self.choose(BIG).unwrap().account_id
        }
    }

    fn choose(task: &str, agent: Option<&str>, lead: &str, switch: bool, spent: &[(&str, &str)]) -> Result<Decision, String> {
        Case { agent, own: (lead, Whose::Lead), switch, spent, ..Case::default() }.choose(task)
    }

    /// The rules of the owner's computer on 23.12.2026: they name an account that no reading knows.
    fn rules_on_firma2() -> Vec<Rule> {
        router::default_rules().into_iter().map(|r| if r.agent == "claude" { Rule { account_id: "firma2".into(), ..r } } else { r }).collect()
    }

    #[test]
    fn the_account_of_the_lead_or_the_project_goes_before_the_one_in_a_rule() {
        for whose in [Whose::Lead, Whose::Project] {
            for switch in [false, true] {
                for free in [&["claude-default"][..], &["firma2"], &[]] {
                    let d = Case { rules: rules_on_firma2(), own: ("claude-default", whose), switch, free, ..Case::default() }.choose(BIG).unwrap();
                    assert_eq!((&*d.agent, &*d.model, &*d.account_id), ("claude", "opus", "claude-default"), "{whose:?} {switch} {free:?}");
                    let of = if whose == Whose::Lead { "konto Kierownika" } else { "konto projektu" };
                    assert!(d.reason.contains(&format!("konto claude-default: {of}")) && d.reason.contains("reguła Auto wskazuje firma2"), "{}", d.reason);
                }
            }
        }
    }

    #[test]
    fn another_account_comes_in_only_when_the_limit_of_that_one_is_known_to_be_used_up() {
        let spent = [("account:claude-default", "limit 7d wyczerpany do 25.12 23:00")];
        let case = |rules, switch, free| Case { rules, switch, free, spent: &spent, ..Case::default() };
        let d = case(router::default_rules(), true, &["firma2"][..]).choose(BIG).unwrap();
        assert_eq!((&*d.agent, &*d.account_id), ("claude", "firma2"));
        assert!(d.reason.contains("konto firma2 (ma wolne miejsce), bo konto Kierownika claude-default odpada: limit 7d wyczerpany do 25.12 23:00"), "{}", d.reason);
        // The owner named it in a rule, so it needs no other leave.
        assert_eq!(case(rules_on_firma2(), false, &["firma2"]).account(), "firma2");
        assert_eq!(case(router::default_rules(), false, &["firma2"]).choose(BIG).unwrap().agent, "codex");
        assert_ne!(case(router::default_rules(), true, &["klucz"]).account(), "klucz", "a paid key is never taken unasked");
    }

    #[test]
    fn an_account_with_an_unknown_limit_never_goes_before_one_with_known_room() {
        let accounts = |ids: [&str; 3]| ids.map(String::from).to_vec();
        for ids in [accounts(["claude-default", "firma2", "firma3"]), accounts(["claude-default", "firma3", "firma2"])] {
            let av = |spent: &[(&str, &str)]| { let mut av = availability(spent); av.accounts.insert("claude".into(), ids.clone()); av };
            let pick = |own: (&str, Whose), rules: &[Rule], spent: &[(&str, &str)], free: &[&str]| {
                let of = |a: &str| (a == "claude").then(|| (own.0.to_string(), own.1)).or_else(|| (a == "codex").then(|| ("codex-default".into(), Whose::Default)));
                let money = Money { named: None, own: &of, switch: true, paid: &|_| false, free: &|id| free.contains(&id) };
                decide(rules, &router::profile_from_prompt(BIG), None, &av(spent), &money).unwrap().unwrap().account_id
            };
            let (own, spent) = (("claude-default", Whose::Lead), [("account:claude-default", "7d")]);
            assert_eq!(pick(own, &router::default_rules(), &spent, &["firma3"]), "firma3");
            assert_eq!(pick(own, &rules_on_firma2(), &spent, &["firma3"]), "firma3", "not even when a rule names it");
            assert_eq!(pick(own, &rules_on_firma2(), &spent, &["codex-default"]), "codex-default");
            // Nobody chose the default account of the agent.
            assert_eq!(pick(("claude-default", Whose::Default), &rules_on_firma2(), &[], &["claude-default"]), "claude-default");
            assert_eq!(pick(("claude-default", Whose::Default), &rules_on_firma2(), &[], &[]), "firma2", "both are unknown: the rule decides");
            // With nothing better left it is still worth a try.
            let all = [("account:claude-default", "7d"), ("codex", "7d"), ("agy", "7d")];
            assert_eq!(pick(own, &rules_on_firma2(), &all, &[]), "firma2");
        }
    }

    #[test]
    fn a_paid_key_is_not_taken_for_an_agent_without_an_account_of_the_lead() {
        let money = |named| Money { named, own: &|_| None, switch: true, paid: &|id| id == "klucz", free: &|_| false };
        for account in ["", "klucz"] {
            let rules = [Rule { agent: "opencode".into(), account_id: account.into(), ..Rule::default() }];
            let mut av = availability(&[]);
            av.accounts.insert("opencode".into(), vec!["klucz".into()]);
            let choose = |av: &Availability, named| decide(&rules, &Profile::default(), Some("opencode"), av, &money(named)).unwrap().map(|d| d.account_id);
            assert_eq!(choose(&av, None), None);
            assert_eq!(choose(&av, Some("klucz")).as_deref(), Some("klucz"), "a named one is");
            av.accounts.insert("opencode".into(), vec!["klucz".into(), "darmowe".into()]);
            assert_eq!(choose(&av, None).as_deref(), Some("darmowe"));
        }
    }

    #[test]
    fn a_manager_takes_only_accounts_that_cost_nothing_by_use_and_are_its_own_or_the_projects() {
        let all = fixture_accounts();
        let ask = |agent: &str, account: Option<&str>, named: bool| why_ask(&all, agent, account, named, &["claude-default"], &[]);
        for (agent, account, named) in [
            ("claude", Some("claude-default"), true), ("claude", None, false), ("codex", None, false), ("antigravity", None, false),
            // Desk took another subscription by the owner's rules of Auto.
            ("claude", Some("obce"), false),
        ] { assert_eq!(ask(agent, account, named), None, "{agent} {account:?}"); }
        for (agent, account, named) in [
            ("claude", Some("obce"), true), ("claude", Some("klucz"), false), ("claude", Some("nie-ma"), false), ("codex", Some("claude-default"), true),
            ("api:fixture", None, false), ("opencode", None, false), ("mistral-vibe", None, false), ("own-agent", None, false),
        ] { assert!(ask(agent, account, named).is_some(), "{agent} {account:?}"); }
        // The paid one stays a question even when it is the Manager's own, or the agent's default.
        assert!(why_ask(&all, "claude", Some("klucz"), true, &["klucz"], &[]).is_some());
        // What the owner called free goes without a question, and nothing else does.
        let free = ["mistral-vibe".to_string(), "claude".to_string()];
        let ask = |agent: &str, account: Option<&str>| why_ask(&all, agent, account, true, &["claude-default"], &free);
        assert_eq!(ask("mistral-vibe", None), None);
        for (agent, account) in [("mistral-vibe", Some("klucz")), ("opencode", None), ("claude", Some("klucz")), ("claude", Some("obce"))] {
            assert!(ask(agent, account).is_some(), "{agent} {account:?}");
        }
        // Not even a free agent, when its default account is a paid key.
        let mut with_key = all.clone();
        with_key.push(accounts::Account { id: "oc".into(), agent: "opencode".into(), is_default: true, ..all[2].clone() });
        let free = ["opencode".to_string()];
        assert_eq!(why_ask(&all, "opencode", None, true, &[], &free), None);
        assert!(why_ask(&with_key, "opencode", None, true, &[], &free).is_some());
        let mut all = all.clone();
        (all[0].is_default, all[2].is_default) = (false, true);
        assert!(why_ask(&all, "claude", None, false, &[], &[]).is_some());
    }

    #[test]
    fn a_named_account_wins_whatever_is_known_about_its_limit() {
        for spent in [&[][..], &[("account:firma2", "limit 7d wyczerpany do 25.12 23:00")], &[("claude", "7d"), ("account:firma2/opus", "7d")]] {
            let d = Case { named: Some("firma2"), spent, free: &["claude-default"], ..Case::default() }.choose(BIG).unwrap();
            assert_eq!((&*d.agent, &*d.model, &*d.account_id), ("claude", "opus", "firma2"));
            assert!(d.reason.contains("konto firma2 (wskazane)"), "{}", d.reason);
            assert_eq!(d.reason.contains("uwaga"), spent.iter().any(|(key, _)| key.starts_with("account:firma2")), "{}", d.reason);
        }
    }

    #[test]
    fn the_advice_names_the_freest_account_of_the_same_agent_first() {
        let row = |id: &str, agent: &str, used: &[f64]| AccountUsage {
            account_id: id.into(), agent: agent.into(),
            windows: used.iter().zip(["5h", "7d"]).map(|(used, label)| Window { label: label.into(), used_percent: *used, resets_at: 9, group: None }).collect(),
        };
        let rows = [row("firma2", "claude", &[5.0, 100.0]), row("codex-default", "codex", &[1.0, 2.0]), row("claude-default", "claude", &[33.0, 64.0]), row("firma3", "claude", &[90.0, 10.0])];
        let text = advice(&rows, Some("claude"), &[]);
        assert!(text.starts_with("Use account \"claude-default\" with agent \"claude\"") && text.contains("5h 33%, 7d 64%") && !text.contains("firma2"), "{text}");
        assert!(advice(&rows[..2], Some("claude"), &[]).contains("\"codex-default\" with agent \"codex\""));
        let back = spent::Spent { agent: "claude".into(), account: "firma2".into(), model: None, label: "7d".into(), until: 1_798_236_000, at: 0 };
        let text = advice(&rows[..1], Some("claude"), &[back]);
        assert!(text.contains("no account with room") && text.contains("firma2 at ") && text.contains("Ask the owner"), "{text}");
        assert!(!has_room(&rows, "unknown") && !has_room(&[row("x", "claude", &[])], "x"), "nothing read is not room");
    }

    #[test]
    fn a_small_task_gets_a_cheaper_model_than_a_big_one_on_the_account_of_the_lead() {
        let small = choose(SMALL, None, "firma2", false, &[]).unwrap();
        let big = choose(BIG, None, "firma2", false, &[]).unwrap();
        assert_eq!([(&*small.agent, &*small.model, &*small.account_id), (&*big.agent, &*big.model, &*big.account_id)], [("claude", "sonnet", "firma2"), ("claude", "opus", "firma2")]);
        assert!(router::weight(&small.model) < router::weight(&big.model));
        assert_eq!((effort_for("low", Size::Small, "high"), effort_for("low", Size::Large, "")), ("low".into(), "high".into()));
        assert_eq!((effort_for("medium", Size::Large, "high"), effort_for("", Size::Large, "high")), ("medium".into(), String::new()), "the owner's setting wins");
    }

    #[test]
    fn a_used_up_account_moves_the_work_to_another_provider_and_to_another_account_only_when_the_owner_lets_it() {
        let spent = [("account:claude-default", "7d")];
        let d = choose(BIG, None, "claude-default", false, &spent).unwrap();
        assert_eq!((&*d.agent, &*d.account_id), ("codex", "codex-default"));
        assert!(d.reason.contains("wykorzystany limit"), "{}", d.reason);
        // Nobody knows whether firma2 has room: the other provider goes first, unless the agent was named.
        assert_eq!(choose(BIG, None, "claude-default", true, &spent).unwrap().agent, "codex");
        assert_eq!(choose(BIG, Some("claude"), "claude-default", true, &spent).unwrap().account_id, "firma2");
        // An agent that was named is not replaced: the lead hears why.
        assert!(choose(BIG, Some("claude"), "claude-default", false, &spent).unwrap_err().contains("wykorzystany limit"));
        // Neither a paid key nor OpenCode, whose provider is not known, is taken unasked.
        let all = [("account:claude-default", "7d"), ("account:firma2", "7d"), ("codex", "7d"), ("agy", "7d")];
        assert!(choose(BIG, None, "claude-default", true, &all).is_err());
    }

    #[test]
    fn the_reason_names_the_cost_and_its_source_and_says_what_is_not_known() {
        let d = choose(SMALL, None, "claude-default", false, &[]).unwrap();
        let rate = Rate { model: "sonnet".into(), name: "Sonnet 5.6".into(), effort: Some("low".into()), window: Some(1_000_000), price_in: Some(3.0), price_out: Some(15.0), source: "Artificial Analysis".into(), at: Some(1_797_979_741_274) };
        let week = [Window { label: "7d".into(), used_percent: 61.4, resets_at: 0, group: None }];
        let text = explain(&d, false, "low", Named::default(), Some(&rate), false, Some(&week));
        assert!(text.contains("kod, małe zadanie") && text.contains("wysiłek low") && text.contains("7d 61%") && text.contains("okno 1000 tys. tokenów") && !text.contains('$'), "{text}");
        let text = explain(&d, false, "low", Named::default(), Some(&rate), true, None);
        assert!(text.contains("$3 / $15 za 1 mln") && text.contains("Artificial Analysis, 2026-12-22"), "{text}");
        let text = explain(&d, false, "low", Named::default(), None, false, None);
        assert!(text.contains("limitu konta nieznane") && text.contains("okno modelu nieznane"), "{text}");
        assert!(explain(&d, false, "low", Named::default(), None, true, None).contains("cena nieznana"));
        // The lead named another effort than the one a model was looked for with.
        assert!(!text.contains("wskazany"), "{text}");
        let text = explain(&d, false, "high", Named { agent: true, effort: true }, Some(&rate), false, None);
        assert!(text.contains("agent claude (wskazany)") && text.contains("wysiłek high (wskazany)") && !text.contains("wysiłek low"), "{text}");
    }

    #[test]
    fn a_further_task_is_checked_against_the_session_that_would_do_it() {
        let talk = Talk { agent: "claude".into(), model: "haiku".into(), name: "Haiku 5.5".into(), by_desk: true, context_used: Some(30_000), window: Some(200_000), ..Talk::default() };
        let advice = |now: &Talk, task: &str, spent: Option<&str>| fit(now, &router::profile_from_prompt(task), task, spent, None);
        let ok = advice(&talk, SMALL, None);
        assert_eq!(ok.advice, Advice::Fits);
        assert!(ok.why.contains("kontekst 15%") && ok.why.contains("od nowa"), "{}", ok.why);

        let full = advice(&Talk { context_used: Some(170_000), ..talk.clone() }, SMALL, None);
        assert_eq!(full.advice, Advice::Fresh);
        assert!(full.why.contains("85%"), "{}", full.why);

        let spent = advice(&talk, SMALL, Some("wykorzystany limit konta (7d)"));
        assert!(spent.advice == Advice::Fresh && spent.why.contains("7d"), "{}", spent.why);

        let better = Some(Better { model: "opus".into(), name: "Opus 5.6".into(), effort: "high".into() });
        let weak = advice(&Talk { better: better.clone(), ..talk.clone() }, BIG, None);
        assert_eq!(weak.advice, Advice::ChangeModel);
        assert!(weak.why.contains("Opus 5.6 (opus, effort high)") && weak.why.contains("pamięć podręczna"), "{}", weak.why);
        // What somebody chose by hand stays.
        let chosen = advice(&Talk { better, by_desk: false, ..talk.clone() }, BIG, None);
        assert!(chosen.advice == Advice::Fits && chosen.why.contains("Haiku 5.5 (wskazany)"), "{}", chosen.why);

        assert_eq!(advice(&Talk { agent: "opencode".into(), ..talk.clone() }, "Popraw układ według zrzut.png", None).advice, Advice::Fresh);
        assert!(advice(&Talk { context_used: None, window: None, ..talk }, SMALL, None).why.contains("nieznana"));
    }
}
