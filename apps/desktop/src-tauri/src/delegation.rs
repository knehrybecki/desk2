//! Which agent, model and effort suit work that one session gives to another, and whether a session still suits a
//! further task. The rules and limits are those of Auto (`router`, `routing_runtime`); what a model costs and holds
//! comes from the window, which has the models of the agents and their benchmarks.

use crate::layout::Layout;
use crate::router::{self, Availability, Decision, Profile, Rule, Size};
use crate::usage::Window;
use crate::{accounts, phone_host, routing_runtime};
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

/// The rules for this work: only of `agent` when one was named, and on the account the work belongs to. Another account
/// of the same agent counts only when the owner lets Desk switch accounts at a limit.
fn rules_for(rules: &[Rule], agent: Option<&str>, own: &dyn Fn(&str) -> Option<String>, switch: bool) -> Vec<Rule> {
    rules.iter().filter(|r| agent.is_none_or(|a| a == r.agent))
        // OpenCode has no provider of its own: where the work would go is not known, so Desk does not send it there.
        .filter(|r| r.agent != "opencode" || agent.is_some())
        .map(|r| {
            let mut r = r.clone();
            if r.account_id.is_empty() && !switch { r.account_id = own(&r.agent).unwrap_or_default(); }
            r
        }).collect()
}

/// The account the work belongs to first, then the other subscriptions. An API key is paid for by use: never taken on
/// Desk's own accord.
fn accounts_first(av: &mut Availability, own: &dyn Fn(&str) -> Option<String>, paid: &dyn Fn(&str) -> bool) {
    for (agent, ids) in &mut av.accounts {
        let first = own(agent);
        ids.retain(|id| Some(id) == first.as_ref() || !paid(id));
        ids.sort_by_key(|id| Some(id) != first.as_ref());
    }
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
        Some(all) if !all.is_empty() => format!("limit konta wykorzystany: {}", all.iter().map(|w| format!("{} {:.0}%", w.label, w.used_percent)).collect::<Vec<_>>().join(", ")),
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

/// Agent, account, model and effort for a task without a model; an effort that was named stays. `Ok(None)`: the rules say
/// nothing about this agent.
pub(crate) fn suggest(
    app: &AppHandle, layout: &Layout, agent: Option<&str>, account: Option<&str>, named_effort: Option<&str>, own: &dyn Fn(&str) -> Option<String>, task: &str,
) -> Result<Option<Suggestion>, String> {
    let support = crate::env::support_dir();
    // Without the older command "gemini" is Antigravity.
    let wanted = agent.map(|a| if a == "gemini" && crate::agents::which("gemini").is_none() { "agy" } else { routed(a) });
    if wanted.is_some_and(|a| !matches!(a, "claude" | "codex" | "gemini" | "agy" | "opencode")) { return Ok(None); }
    let paid = |id: &str| is_api(&support, Some(id));
    let own = |a: &str| account.map(String::from).or_else(|| own(a));
    let switch = layout.auto_switch_accounts && account.is_none();
    let mut av = routing_runtime::current_availability(&wanted.map_or(vec!["claude", "codex", "gemini", "agy"], |a| vec![a]));
    accounts_first(&mut av, &own, &paid);
    let mut rules = rules_for(&router::load(&support)?.rules, wanted, &own, switch);
    if let Some(id) = account {
        // An account named without an agent leaves only the agent it belongs to.
        rules.retain(|r| av.accounts.get(&r.agent).is_some_and(|ids| ids.iter().any(|i| i == id)));
    }
    if rules.is_empty() { return Ok(None); }
    let p = router::profile_from_prompt(task);
    let d = router::route(&p, &rules, &av, &[])?;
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

    fn choose(task: &str, agent: Option<&str>, lead: &str, switch: bool, spent: &[(&str, &str)]) -> Result<Decision, String> {
        let own = |a: &str| match a { "claude" => Some(lead.to_string()), "codex" => Some("codex-default".into()), _ => None };
        let mut av = availability(spent);
        accounts_first(&mut av, &own, &|id| id == "klucz");
        router::route(&router::profile_from_prompt(task), &rules_for(&router::default_rules(), agent, &own, switch), &av, &[])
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
        let d = choose(BIG, None, "claude-default", true, &spent).unwrap();
        assert_eq!((&*d.agent, &*d.account_id), ("claude", "firma2"));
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
        let week = [Window { label: "7d".into(), used_percent: 61.4, resets_at: 0 }];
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
