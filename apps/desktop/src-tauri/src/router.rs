//! "Auto" mode: picks agent + model + effort for a task from editable rules,
//! skips providers whose plan limit is spent, falls back to the next one when
//! a run hits a limit and records why it chose what it chose.
//!
//! The decision logic is pure (`route`); the rules, the decision log and the
//! savings counter live in `router.json` in the support dir. Bots and workflow
//! nodes call [`resolve`]; the chat can call it later the same way.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
static STORE_LOCK: Mutex<()> = Mutex::new(());

/// The provider id that means "let Desk choose".
pub const AUTO: &str = "auto";
/// Decisions kept in the log.
const LOG_MAX: usize = 100;
/// A window at or above this share of its limit counts as spent.
pub const SPENT_PERCENT: f64 = 99.5;
/// Heuristic comparison weight, not a provider price or a billed monetary amount.
pub const TOP_WEIGHT: u32 = 15;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    #[default]
    Code,
    Review,
    Research,
    Writing,
    Quick,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Size {
    Small,
    #[default]
    Medium,
    Large,
}

/// What the task needs, as far as Desk can tell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Profile {
    pub kind: Kind,
    pub size: Size,
    pub needs_tools: bool,
    pub needs_vision: bool,
}

/// One editable rule: the first one whose conditions match and whose
/// provider is available wins.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Rule {
    pub kind: Option<Kind>,
    pub min_size: Option<Size>,
    pub max_size: Option<Size>,
    pub needs_tools: Option<bool>,
    pub needs_vision: Option<bool>,
    pub agent: String,
    pub account_id: String,
    /// Empty = the CLI's own default model.
    pub model: String,
    /// Empty = the CLI's default effort.
    pub effort: String,
}

impl Default for Rule {
    fn default() -> Self {
        Rule { kind: None, min_size: None, max_size: None, needs_tools: None, needs_vision: None, agent: String::new(), account_id: String::new(), model: String::new(), effort: String::new() }
    }
}

impl Rule {
    pub(crate) fn matches(&self, p: &Profile) -> bool {
        self.kind.is_none_or(|k| k == p.kind)
            && self.min_size.is_none_or(|s| p.size >= s)
            && self.max_size.is_none_or(|s| p.size <= s)
            && self.needs_tools.is_none_or(|n| p.needs_tools == n)
            && self.needs_vision.is_none_or(|n| p.needs_vision == n)
    }
}

fn rule(kind: Option<Kind>, min: Option<Size>, max: Option<Size>, agent: &str, model: &str, effort: &str) -> Rule {
    Rule { kind, min_size: min, max_size: max, agent: agent.into(), model: model.into(), effort: effort.into(), ..Default::default() }
}

fn vision_rule(agent: &str, model: &str, effort: &str) -> Rule {
    Rule { needs_vision: Some(true), agent: agent.into(), model: model.into(), effort: effort.into(), ..Default::default() }
}

/// Built-in Auto ruleset revision. Non-custom stores upgrade automatically.
pub const BUILTIN_RULES_VERSION: u32 = 3;

pub fn default_rules() -> Vec<Rule> {
    use Kind::*;
    use Size::*;
    vec![
        // Multimodal / screenshots: always prefer strong vision-capable models over Haiku.
        vision_rule("claude", "sonnet", ""),
        vision_rule("gemini", "", ""),
        vision_rule("agy", "", ""),
        vision_rule("codex", "", "medium"),
        // Short Q&A / quick lookups: fastest & cheapest first, quota-aware fallbacks next.
        rule(Some(Quick), None, None, "claude", "haiku", ""),
        rule(Some(Quick), None, None, "gemini", "", ""),
        rule(Some(Quick), None, None, "agy", "", ""),
        rule(Some(Quick), None, None, "mistral-vibe", "", ""),
        rule(Some(Quick), None, None, "codex", "", "low"),
        // Large engineering / architecture / multi-file refactors: frontier models with high effort.
        rule(Some(Code), Some(Large), None, "claude", "opus", "high"),
        rule(Some(Code), Some(Large), None, "codex", "", "high"),
        rule(Some(Code), Some(Large), None, "agy", "", ""),
        rule(Some(Code), Some(Large), None, "claude", "sonnet", "high"),
        rule(Some(Code), Some(Large), None, "gemini", "", ""),
        // Small & medium coding tasks (fixes, features, edits): balanced flagship chain.
        rule(Some(Code), None, Some(Medium), "claude", "sonnet", ""),
        rule(Some(Code), None, Some(Medium), "codex", "", "medium"),
        rule(Some(Code), None, Some(Medium), "agy", "", ""),
        rule(Some(Code), None, Some(Medium), "mistral-vibe", "", ""),
        rule(Some(Code), None, Some(Medium), "gemini", "", ""),
        // Code review & audits: thorough reasoning first.
        rule(Some(Review), None, None, "claude", "sonnet", "high"),
        rule(Some(Review), None, None, "codex", "", "high"),
        rule(Some(Review), None, None, "agy", "", ""),
        rule(Some(Review), None, None, "mistral-vibe", "", ""),
        rule(Some(Review), None, None, "gemini", "", ""),
        // Web & deep research: Gemini / Sonnet / Antigravity / Codex.
        rule(Some(Research), None, None, "gemini", "", ""),
        rule(Some(Research), None, None, "claude", "sonnet", ""),
        rule(Some(Research), None, None, "agy", "", ""),
        rule(Some(Research), None, None, "codex", "", ""),
        // Writing, documentation, copy, translations.
        rule(Some(Writing), None, None, "claude", "sonnet", ""),
        rule(Some(Writing), None, None, "agy", "", ""),
        rule(Some(Writing), None, None, "mistral-vibe", "", ""),
        rule(Some(Writing), None, None, "codex", "", ""),
        rule(Some(Writing), None, None, "gemini", "", ""),
        // Global fallback chain across every installed provider.
        rule(None, None, None, "claude", "sonnet", ""),
        rule(None, None, None, "codex", "", ""),
        rule(None, None, None, "agy", "", ""),
        rule(None, None, None, "mistral-vibe", "", ""),
        rule(None, None, None, "gemini", "", ""),
        rule(None, None, None, "opencode", "", ""),
    ]
}

/// Which agents are installed and which are out of limit right now.
#[derive(Debug, Clone, Default)]
pub struct Availability {
    pub installed: BTreeSet<String>,
    /// Account ids in preference order (default first).
    pub accounts: BTreeMap<String, Vec<String>>,
    /// Keys: an agent id, or `agy/gemini` / `agy/other` for Antigravity's two quota groups.
    pub spent: BTreeMap<String, String>,
}

impl Availability {
    pub(crate) fn spent_reason(&self, agent: &str, model: &str) -> Option<&String> {
        if agent == "agy" {
            if model.is_empty() { return self.spent.get("agy").or_else(|| self.spent.get("agy/gemini")).or_else(|| self.spent.get("agy/other")); }
            let group = if model.to_ascii_lowercase().contains("gemini") { "agy/gemini" } else { "agy/other" };
            return self.spent.get(group);
        }
        self.spent.get(agent)
    }

    /// Why the account cannot take work with this model. `account:<id>/<word>` counts only for models with that word.
    pub(crate) fn account_spent(&self, id: &str, model: &str) -> Option<&String> {
        let whole = format!("account:{id}");
        self.spent.get(&whole).or_else(|| self.spent.iter().find(|(key, _)| {
            let word = key.strip_prefix(&whole).and_then(|rest| rest.strip_prefix('/'));
            word.is_some_and(|word| model.is_empty() || model.to_lowercase().contains(word))
        }).map(|(_, why)| why))
    }
}

/// Providers that take images as input.
pub(crate) fn sees_images(agent: &str) -> bool {
    matches!(agent, "claude" | "codex" | "gemini" | "agy")
}

/// Providers that can run tools (edit files, run commands) headless.
pub(crate) fn uses_tools(agent: &str) -> bool {
    matches!(agent, "claude" | "codex" | "gemini" | "agy" | "opencode" | "mistral-vibe")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub agent: String,
    pub account_id: String,
    pub model: String,
    pub effort: String,
    /// Why this one, in plain words (shown next to the run).
    pub reason: String,
    /// Candidates passed over, "agent: why".
    pub skipped: Vec<String>,
}

fn label(agent: &str, model: &str) -> String {
    if model.is_empty() { agent.to_string() } else { format!("{agent}/{model}") }
}

/// Picks the first available rule match. `exclude` holds agents that already
/// failed this run (the fallback path).
pub fn route(p: &Profile, rules: &[Rule], av: &Availability, exclude: &[String]) -> Result<Decision, String> {
    let mut skipped: Vec<String> = vec![];
    let mut seen = BTreeSet::new();
    for r in rules.iter().filter(|r| r.matches(p)) {
        let base_label = label(&r.agent, &r.model);
        let id = format!("{base_label}:{}", r.account_id);
        let display_id = if r.account_id.is_empty() { base_label.clone() } else { id.clone() };
        let candidates = if r.account_id.is_empty() {
            av.accounts.get(&r.agent).cloned().unwrap_or_else(|| vec![String::new()])
        } else {
            vec![r.account_id.clone()]
        };
        let account = candidates.iter().find(|cid| {
            av.account_spent(cid, &r.model).is_none()
                && !exclude.contains(&format!("account:{cid}"))
        });
        let account_id = account.cloned().unwrap_or_default();
        if !seen.insert(id.clone()) {
            continue;
        }
        let why = if !r.account_id.is_empty() && !av.accounts.get(&r.agent).is_some_and(|ids| ids.contains(&r.account_id)) {
            Some("konto nie istnieje dla tego dostawcy".to_string())
        } else if !av.installed.contains(&r.agent) {
            Some("agent nie jest zainstalowany".to_string())
        } else if exclude.contains(&r.agent) {
            Some("limit podczas tej próby".to_string())
        } else if let Some(w) = av.spent_reason(&r.agent, &r.model) {
            Some(format!("wykorzystany limit ({w})"))
        } else if account.is_none() {
            let all_excluded = !candidates.is_empty()
                && candidates.iter().all(|cid| exclude.contains(&format!("account:{cid}")));
            if all_excluded {
                Some("limit konta podczas tej próby".to_string())
            } else if let Some(w) = candidates
                .iter()
                .find_map(|cid| av.account_spent(cid, &r.model))
            {
                Some(format!("wykorzystany limit konta ({w})"))
            } else {
                Some("limit konta został wykorzystany".to_string())
            }
        } else if p.needs_vision && !sees_images(&r.agent) {
            Some("nie obsługuje obrazów".to_string())
        } else if p.needs_tools && !uses_tools(&r.agent) {
            Some("nie obsługuje narzędzi".to_string())
        } else {
            None
        };
        if let Some(why) = why {
            skipped.push(format!("{display_id}: {why}"));
            continue;
        }
        if r.account_id.is_empty() && !account_id.is_empty() {
            for cid in &candidates {
                if cid == &account_id {
                    break;
                }
                if let Some(w) = av.account_spent(cid, &r.model) {
                    skipped.push(format!("konto {cid}: wykorzystany limit ({w})"));
                } else if exclude.contains(&format!("account:{cid}")) {
                    skipped.push(format!("konto {cid}: limit podczas tej próby"));
                }
            }
        }
        let kind = match p.kind { Kind::Code => "kod", Kind::Review => "przegląd", Kind::Research => "badanie", Kind::Writing => "pisanie", Kind::Quick => "krótka odpowiedź" };
        let size = match p.size { Size::Small => "małe", Size::Medium => "średnie", Size::Large => "duże" };
        let chosen = if !r.account_id.is_empty() {
            id
        } else if !account_id.is_empty() {
            format!("{base_label} (konto {account_id})")
        } else {
            base_label
        };
        let mut reason = format!("{kind}, {size} zadanie: reguła {chosen}");
        if !skipped.is_empty() {
            reason.push_str(&format!("; pominięto {}", skipped.join(", ")));
        }
        return Ok(Decision { agent: r.agent.clone(), account_id, model: r.model.clone(), effort: r.effort.clone(), reason, skipped });
    }
    Err(if skipped.is_empty() {
        "Żadna reguła Auto nie pasuje do zadania".to_string()
    } else {
        let limits = limits_of(p, rules, av, exclude);
        format!("Brak dostępnego agenta: {}", if limits.is_empty() { skipped } else { limits }.join("; "))
    })
}

/// What holds each account that Auto could take for this task, once each and with the time when that is known. The list
/// of rules says the same account many times, and calls an agent that this conversation may not use "not installed".
fn limits_of(p: &Profile, rules: &[Rule], av: &Availability, exclude: &[String]) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let mut seen = BTreeSet::new();
    for r in rules.iter().filter(|r| r.matches(p) && av.installed.contains(&r.agent)) {
        let ids = if r.account_id.is_empty() { av.accounts.get(&r.agent).cloned().unwrap_or_default() } else { vec![r.account_id.clone()] };
        for id in if ids.is_empty() { vec![String::new()] } else { ids } {
            let refused = exclude.contains(&r.agent) || exclude.contains(&format!("account:{id}"));
            // Some sources name only the window ("7d").
            let why = av.account_spent(&id, &r.model).or_else(|| av.spent_reason(&r.agent, &r.model))
                .map(|w| if w.contains("limit") { w.clone() } else { format!("wykorzystany limit ({w})") })
                .or_else(|| refused.then(|| "limit przy ostatniej próbie".to_string()));
            let Some(why) = why else { continue };
            if !seen.insert((r.agent.clone(), id.clone())) { continue; }
            out.push(if id.is_empty() { format!("{}: {why}", r.agent) } else { format!("{} ({id}): {why}", r.agent) });
        }
    }
    out
}

/// How many different things in the text (in lower case) belong to work on code. From two on it is such work, whatever
/// else it mentions: a long task also names the changelog, a review or a screen.
fn code_signs(t: &str) -> usize {
    const FILES: [&str; 26] = [
        "rs", "ts", "tsx", "js", "jsx", "mjs", "py", "go", "java", "kt", "swift", "c", "cpp", "h", "cs", "php", "rb", "sh", "sql", "css", "scss", "html", "vue", "json", "toml", "yaml",
    ];
    let words: Vec<&str> = t.split(|c: char| c.is_whitespace() || "()[]{},;\"'`„”<>".contains(c)).map(|w| w.trim_matches(['.', ':', '!', '?'])).filter(|w| !w.is_empty()).collect();
    let starts = |all: &[&str]| words.iter().any(|w| all.iter().any(|s| w.starts_with(s)));
    let is = |all: &[&str]| words.iter().any(|w| all.contains(w));
    // "router.rs", "src/chat.rs:12", "node.js" is a name and no path, but it speaks of code just as well.
    let file = words.iter().any(|w| w.split(':').next().and_then(|w| w.rsplit_once('.')).is_some_and(|(name, ext)| !name.is_empty() && !name.contains("//") && FILES.contains(&ext)));
    let list = ["done when", "gotowe, gdy", "gotowe gdy", "kryteria odbioru", "definition of done"].iter().any(|w| t.contains(w));
    [
        list, list, file,
        starts(&["commit", "commici", "worktree", "gałęz", "gałąź", "galez", "galaz", "branch", "rebase", "merge", "scal"]),
        is(&["test", "testy", "testów", "testow", "testami", "testu", "testem", "tests", "cargo", "pnpm", "npm", "vitest", "pytest", "typecheck", "lint", "build"]),
        starts(&["implement", "zaimplementuj", "refaktor", "refactor", "napraw", "popraw", "fix", "debug", "przebuduj", "zbuduj", "dodaj"]),
    ].into_iter().filter(|sign| *sign).count()
}

/// A rough profile from the prompt text, used when the caller gives none.
pub fn profile_from_prompt(prompt: &str) -> Profile {
    let t = prompt.to_lowercase();
    let on_code = code_signs(&t) >= 2;
    // What work on code is about stands at its beginning; further on the same words are only details of it.
    let head: String = if on_code { t.chars().take(160).collect() } else { t.clone() };
    let has = |words: &[&str]| words.iter().any(|w| t.contains(w));
    let asks = |words: &[&str]| words.iter().any(|w| head.contains(w));
    let len = prompt.chars().count();
    let kind = if asks(&[
        "review", "przejrzyj", "code review", "audit", "audyt",
        "sprawdź kod", "sprawdz kod", "oceń kod", "ocen kod", "pull request", "pr diff",
    ]) {
        Kind::Review
    } else if asks(&[
        "research", "zbadaj", "porównaj", "porownaj", "compare", "find out",
        "sprawdź w sieci", "sprawdz w sieci", "search the web", "wyszukaj", "poszukaj",
    ]) {
        Kind::Research
    } else if asks(&[
        "write a post", "napisz tekst", "napisz e-mail", "napisz mail", "podsumuj", "streść", "stresc",
        "przetłumacz", "przetlumacz", "napisz artykuł", "napisz post", "napisz dokumentacj",
    ]) || !on_code && has(&["draft", "dokumentacj", "readme", "changelog"]) {
        Kind::Writing
    } else if len < 160 && !has(&[
        "implement", "zaimplementuj", "refactor", "refaktor", "fix", "napraw",
        "build", "dodaj", "add ", "zmień", "zmien", "usuń", "usun", "popraw",
        "stwórz", "stworz", "utwórz", "utworz", "zrób", "zrob", "przebuduj",
        "podłącz", "podlacz", "skonfiguruj", "wdroż", "wdroz", "debug", "test",
        "błąd", "blad", "bug", "kompiluj", "commit", "branch", "git ",
    ]) {
        Kind::Quick
    } else {
        Kind::Code
    };
    let size = if len > 1500 || has(&[
        "entire", "całą", "cala", "cały projekt", "caly projekt", "migrate", "migracj",
        "refactor", "refaktor", "przebuduj", "architektur", "od zera", "from scratch",
        "wszystkie pliki", "end-to-end", "kompleksow", "wieloetapow",
    ]) {
        Size::Large
    } else if len < 280 {
        Size::Small
    } else {
        Size::Medium
    };
    Profile {
        kind,
        size,
        needs_tools: kind != Kind::Quick && kind != Kind::Writing,
        // Work on code speaks of screens and pictures of the app without having any to look at.
        needs_vision: has(&["screenshot", "zrzut", ".png", ".jpg", ".jpeg", ".webp"])
            || !on_code && has(&["ekran", "image", "obraz", "zdjęci", "zdjeci"]),
    }
}

// ── Limits ──────────────────────────────────────────────────────────────────

/// Marks an agent spent when any of its windows is full. A reset in the past
/// is never stored by `usage` (such windows are dropped), so no clock check.
pub fn spent_from_usage(usage: &[crate::usage::Usage]) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for u in usage {
        if let Some(w) = u.windows.iter().find(|w| w.used_percent >= SPENT_PERCENT) {
            out.insert(u.agent.clone(), format!("{} window full", w.label));
        }
    }
    out
}

/// Text of a failed run that means "the plan limit is spent".
pub fn is_limit_error(msg: &str) -> bool {
    let m = msg.to_lowercase();
    [
        "rate limit",
        "rate_limit",
        "usage limit",
        "quota",
        "limit reached",
        "too many requests",
        "429",
        "resource_exhausted",
        "out of credits",
        "credits_required",
        "weekly limit",
        "5-hour limit",
        "hit your weekly limit",
        "hit your limit",
        "resets",
    ]
    .iter()
    .any(|w| m.contains(w))
}

// ── Budget ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Budget {
    /// Tokens per local day; 0 = no budget.
    pub limit_tokens: u64,
    /// Warn from this share of the limit (percent).
    pub warn_percent: u8,
}

impl Default for Budget {
    fn default() -> Self {
        Budget { limit_tokens: 0, warn_percent: 80 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BudgetState {
    Ok,
    Warn,
    Stop,
}

pub fn budget_state(b: &Budget, used: u64) -> BudgetState {
    if b.limit_tokens == 0 {
        BudgetState::Ok
    } else if used >= b.limit_tokens {
        BudgetState::Stop
    } else if used.saturating_mul(100) >= b.limit_tokens.saturating_mul(u64::from(b.warn_percent.min(100))) {
        BudgetState::Warn
    } else {
        BudgetState::Ok
    }
}

/// Explicitly labelled fallback when a CLI does not report token usage.
pub fn estimate_tokens(text: &str) -> u64 {
    (text.chars().count() as u64).div_ceil(4)
}

// ── Savings ─────────────────────────────────────────────────────────────────

/// Heuristic relative model weight. Unknown/default models claim no savings.
pub fn weight(model: &str) -> u32 {
    let m = model.to_ascii_lowercase();
    if m.is_empty() {
        return TOP_WEIGHT;
    }
    for (needle, w) in [("opus", 15), ("pro", 12), ("sonnet", 5), ("flash", 1), ("haiku", 1), ("mini", 1), ("lite", 1), ("fast", 2)] {
        if m.contains(needle) {
            return w;
        }
    }
    TOP_WEIGHT
}

/// Top-model-equivalent tokens a run avoided by using `model`.
pub fn saved_tokens(tokens: u64, model: &str) -> u64 {
    tokens.saturating_mul(u64::from(TOP_WEIGHT.saturating_sub(weight(model)))) / u64::from(TOP_WEIGHT)
}

// ── Store ───────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub at_ms: i64,
    /// Bot id, workflow node id, ... whatever asked.
    pub who: String,
    pub decision: Decision,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Savings {
    /// Tokens Auto ran in total.
    pub tokens: u64,
    /// Top-model-equivalent tokens it did not spend.
    pub saved: u64,
}

fn zero_u32() -> u32 { 0 }

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Store {
    pub rules: Vec<Rule>,
    #[serde(default = "zero_u32")]
    pub rules_version: u32,
    pub custom_rules: bool,
    pub log: Vec<LogEntry>,
    pub savings: Savings,
    /// Per caller and local calendar day. Old days are pruned on write.
    pub ledger: BTreeMap<String, BTreeMap<String, u64>>,
}

impl Default for Store {
    fn default() -> Self {
        Store {
            rules: default_rules(),
            rules_version: BUILTIN_RULES_VERSION,
            custom_rules: false,
            log: vec![],
            savings: Savings::default(),
            ledger: BTreeMap::new(),
        }
    }
}

impl Store {
    fn note(&mut self, who: &str, decision: &Decision, at_ms: i64) {
        self.log.push(LogEntry { at_ms, who: who.to_string(), decision: decision.clone() });
        let cut = self.log.len().saturating_sub(LOG_MAX);
        self.log.drain(..cut);
    }
}

pub fn store_path(support: &Path) -> PathBuf {
    support.join("router.json")
}

pub fn load(support: &Path) -> Result<Store, String> {
    load_checked(support)
}

fn save(support: &Path, s: &Store) -> Result<(), String> {
    let text = serde_json::to_string_pretty(s).map_err(|e| e.to_string())?;
    crate::accounts::write_atomic(&store_path(support), text.as_bytes())
}

pub fn set_rules(support: &Path, rules: Vec<Rule>) -> Result<(), String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "router lock unavailable")?;
    if rules.len() > 100 { return Err("Za dużo reguł Auto".into()); }
    for r in &rules {
        validate_choice(&r.agent, &r.model, &r.effort)?;
        if r.min_size.zip(r.max_size).is_some_and(|(min, max)| min > max) { return Err("Minimalny rozmiar zadania jest większy niż maksymalny".into()); }
        if r.agent.trim().is_empty() || r.agent == AUTO {
            return Err("every rule needs a concrete agent".into());
        }
    }
    let mut s = load_checked(support)?;
    let reset = rules.is_empty();
    s.rules = if reset { default_rules() } else { rules };
    s.custom_rules = !reset;
    s.rules_version = BUILTIN_RULES_VERSION;
    save(support, &s)
}

/// Routes and records the decision. `who` names the asker for the log.
pub fn resolve(
    support: &Path,
    who: &str,
    profile: &Profile,
    av: &Availability,
    exclude: &[String],
    at_ms: i64,
) -> Result<Decision, String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "router lock unavailable")?;
    let mut s = load_checked(support)?;
    let d = route(profile, &s.rules, av, exclude)?;
    s.note(who, &d, at_ms);
    save(support, &s)?;
    Ok(d)
}

/// Records a decision that was made with `route`.
pub fn record(support: &Path, who: &str, decision: &Decision, at_ms: i64) -> Result<(), String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "router lock unavailable")?;
    let mut s = load_checked(support)?;
    s.note(who, decision, at_ms);
    save(support, &s)
}

/// Counts a finished Auto run into the savings counter.
pub fn record_run(support: &Path, model: &str, tokens: u64) -> Result<Savings, String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "router lock unavailable")?;
    let mut s = load_checked(support)?;
    s.savings.tokens = s.savings.tokens.saturating_add(tokens);
    s.savings.saved = s.savings.saved.saturating_add(saved_tokens(tokens, model));
    save(support, &s)?;
    Ok(s.savings)
}

/// Availability from what is installed and the current usage readings.
pub fn availability(agents: &[crate::agents::AgentInfo], usage: &[crate::usage::Usage], extra_spent: &BTreeMap<String, String>) -> Availability {
    let mut spent = spent_from_usage(usage);
    spent.extend(extra_spent.iter().map(|(k, v)| (k.clone(), v.clone())));
    Availability { installed: agents.iter().filter(|a| a.installed).map(|a| a.id.clone()).collect(), spent, accounts: BTreeMap::new() }
}


/// Values become CLI arguments, never shell fragments.
pub fn validate_choice(agent: &str, model: &str, effort: &str) -> Result<(), String> {
    // An API bot profile ("api:<id>") is not routed: its saved profile fixes provider and model.
    let api_profile = agent.strip_prefix("api:").is_some_and(|id| {
        !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    });
    if !api_profile && !matches!(agent, "auto" | "claude" | "codex" | "gemini" | "agy" | "opencode" | "mistral-vibe") {
        return Err("Ten agent nie obsługuje routingu Auto".into());
    }
    if !model.is_empty() && (model.len() > 100 || !model.starts_with(|c: char| c.is_ascii_alphanumeric())
        || !model.chars().all(|c| c.is_ascii_alphanumeric() || "._:/[]@-".contains(c))) {
        return Err("Nieprawidłowa nazwa modelu".into());
    }
    if !matches!(effort, "" | "minimal" | "none" | "low" | "medium" | "high" | "xhigh" | "max") {
        return Err("Nieprawidłowy poziom effort".into());
    }
    Ok(())
}

fn load_checked(support: &Path) -> Result<Store, String> {
    match std::fs::read_to_string(store_path(support)) {
        Ok(text) => {
            let mut store: Store = serde_json::from_str(&text)
                .map_err(|_| "Nie można odczytać reguł i budżetów Auto".to_string())?;
            if !store.custom_rules && store.rules_version < BUILTIN_RULES_VERSION {
                store.rules = default_rules();
                store.rules_version = BUILTIN_RULES_VERSION;
            }
            Ok(store)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Store::default()),
        Err(_) => Err("Nie można odczytać reguł i budżetów Auto".into()),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetStatus { pub state: BudgetState, pub used_tokens: u64, pub remaining: Option<u64> }

pub fn budget_status(support: &Path, who: &str, budget: Budget) -> Result<BudgetStatus, String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "router lock unavailable")?;
    let s = load_checked(support)?;
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let used_tokens = s.ledger.get(who).and_then(|d| d.get(&day)).copied().unwrap_or(0);
    Ok(BudgetStatus { state: budget_state(&budget, used_tokens), used_tokens,
        remaining: (budget.limit_tokens > 0).then(|| budget.limit_tokens.saturating_sub(used_tokens)) })
}

pub fn record_tokens(support: &Path, who: &str, tokens: u64) -> Result<(), String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "router lock unavailable")?;
    let mut s = load_checked(support)?;
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let days = s.ledger.entry(who.into()).or_default();
    let value = days.entry(day.clone()).or_default();
    *value = value.saturating_add(tokens);
    days.retain(|d, _| d == &day);
    save(support, &s)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn av(installed: &[&str], spent: &[(&str, &str)]) -> Availability {
        Availability {
            accounts: BTreeMap::new(),
            installed: installed.iter().map(|s| s.to_string()).collect(),
            spent: spent.iter().map(|(a, w)| (a.to_string(), w.to_string())).collect(),
        }
    }
    fn prof(kind: Kind, size: Size) -> Profile {
        Profile { kind, size, needs_tools: false, needs_vision: false }
    }

    #[test]
    fn spent_account_falls_back_without_replacing_an_explicit_account() {
        let mut a = av(&["claude", "codex"], &[]);
        a.accounts.insert("claude".into(), vec!["first".into(), "second".into()]);
        a.spent.insert("account:first".into(), "5h".into());
        let r = vec![rule(None, None, None, "claude", "sonnet", "")];
        let d = route(&Profile::default(), &r, &a, &[]).unwrap();
        assert_eq!(d.account_id, "second");
        let mut explicit = r[0].clone();
        explicit.account_id = "first".into();
        assert!(route(&Profile::default(), &[explicit], &a, &[]).is_err());
    }
    #[test]
    fn editable_rules_match_tools_and_vision_and_unknown_default_quota_is_conservative() {
        let mut image = rule(None, None, None, "codex", "", ""); image.needs_vision = Some(true); image.needs_tools = Some(true);
        let other = rule(None, None, None, "claude", "", "");
        let available = av(&["claude", "codex"], &[]);
        let rules = [image, other];
        assert_eq!(route(&Profile::default(), &rules, &available, &[]).unwrap().agent, "claude");
        assert_eq!(route(&Profile { needs_tools: true, needs_vision: true, ..Default::default() }, &rules, &available, &[]).unwrap().agent, "codex");
        let quota = av(&["agy"], &[("agy/gemini", "5h")]);
        assert!(route(&Profile::default(), &[rule(None, None, None, "agy", "", "")], &quota, &[]).is_err());
    }

    #[test]
    fn rejects_flag_like_models_and_unsupported_effort_without_writing_rules() {
        let dir = tempfile::tempdir().unwrap();
        assert!(set_rules(dir.path(), vec![rule(None, None, None, "claude", "--bad", "")]).is_err());
        assert!(set_rules(dir.path(), vec![rule(None, None, None, "codex", "gpt-test", "nonsense")]).is_err());
    }

    #[test]
    fn budget_ledger_warns_and_stops_across_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let b = Budget { limit_tokens: 100, warn_percent: 80 };
        record_tokens(dir.path(), "bot-a", 80).unwrap();
        assert_eq!(budget_status(dir.path(), "bot-a", b).unwrap().state, BudgetState::Warn);
        record_tokens(dir.path(), "bot-a", 20).unwrap();
        assert_eq!(budget_status(dir.path(), "bot-a", b).unwrap().state, BudgetState::Stop);
        assert_eq!(budget_status(dir.path(), "bot-b", b).unwrap().used_tokens, 0);
    }

    #[test]
    fn picks_by_rules_kind_and_size() {
        let a = av(&["claude", "codex", "gemini"], &[]);
        let r = default_rules();
        let big = route(&prof(Kind::Code, Size::Large), &r, &a, &[]).unwrap();
        assert_eq!((big.agent.as_str(), big.model.as_str(), big.effort.as_str()), ("claude", "opus", "high"));
        let quick = route(&prof(Kind::Quick, Size::Small), &r, &a, &[]).unwrap();
        assert_eq!((quick.agent.as_str(), quick.model.as_str()), ("claude", "haiku"));
        let res = route(&prof(Kind::Research, Size::Medium), &r, &a, &[]).unwrap();
        assert_eq!(res.agent, "gemini");
        assert!(res.reason.contains("reguła gemini"), "{}", res.reason);
    }

    #[test]
    fn skips_spent_and_missing_providers_and_says_why() {
        let a = av(&["claude", "codex"], &[("claude", "5h window full")]);
        let d = route(&prof(Kind::Code, Size::Large), &default_rules(), &a, &[]).unwrap();
        assert_eq!(d.agent, "codex");
        assert!(d.skipped.iter().any(|s| s.contains("claude/opus") && s.contains("wykorzystany limit")));
        assert!(d.reason.contains("pominięto"));
        let r = route(&prof(Kind::Research, Size::Small), &default_rules(), &a, &[]).unwrap();
        assert_eq!(r.agent, "codex");
        assert!(r.skipped.iter().any(|s| s.contains("gemini") && s.contains("nie jest zainstalowany")));
    }

    #[test]
    fn falls_back_to_next_when_a_run_hits_a_limit() {
        let a = av(&["claude", "codex", "gemini"], &[]);
        let first = route(&prof(Kind::Code, Size::Medium), &default_rules(), &a, &[]).unwrap();
        assert_eq!(first.agent, "claude");
        let next = route(&prof(Kind::Code, Size::Medium), &default_rules(), &a, &[first.agent.clone()]).unwrap();
        assert_eq!(next.agent, "codex");
        assert!(next.reason.contains("limit podczas tej próby"));
        assert!(is_limit_error("Error: 429 Too Many Requests"));
        assert!(is_limit_error("You've hit your usage limit"));
        assert!(!is_limit_error("syntax error"));
    }

    #[test]
    fn routes_to_antigravity_and_opencode_when_the_main_agents_are_spent() {
        let p = prof(Kind::Code, Size::Medium);
        let d = route(&p, &default_rules(), &av(&["claude", "codex", "agy", "opencode"], &[("claude", "x"), ("codex", "x")]), &[]).unwrap();
        assert_eq!(d.agent, "agy");
        let d = route(&p, &default_rules(), &av(&["claude", "codex", "agy", "opencode"], &[("claude", "x"), ("codex", "x"), ("agy", "x")]), &[]).unwrap();
        assert_eq!(d.agent, "opencode");
        validate_choice("opencode", "", "").unwrap();
    }

    #[test]
    fn errors_when_nothing_is_available() {
        let e = route(&prof(Kind::Code, Size::Small), &default_rules(), &av(&[], &[]), &[]).unwrap_err();
        assert!(e.contains("Brak dostępnego agenta"), "{e}");
    }

    #[test]
    fn vision_skips_agents_that_cannot_see() {
        let rules = vec![rule(None, None, None, "aider", "", ""), rule(None, None, None, "claude", "", "")];
        let p = Profile { needs_vision: true, ..Profile::default() };
        let d = route(&p, &rules, &av(&["aider", "claude"], &[]), &[]).unwrap();
        assert_eq!(d.agent, "claude");
    }

    #[test]
    fn agy_quota_groups_are_separate() {
        let rules = vec![rule(None, None, None, "agy", "gemini-neon", ""), rule(None, None, None, "agy", "claude-sonnet", "")];
        let a = av(&["agy"], &[("agy/gemini", "weekly window full")]);
        let d = route(&Profile::default(), &rules, &a, &[]).unwrap();
        assert_eq!(d.model, "claude-sonnet");
    }

    #[test]
    fn usage_marks_full_windows_as_spent() {
        let w = |p: f64| crate::usage::Window { label: "5h".into(), used_percent: p, resets_at: 1, group: None };
        let u = vec![
            crate::usage::Usage { agent: "claude".into(), windows: vec![w(100.0)] },
            crate::usage::Usage { agent: "codex".into(), windows: vec![w(40.0)] },
        ];
        let s = spent_from_usage(&u);
        assert!(s.contains_key("claude") && !s.contains_key("codex"));
    }

    #[test]
    fn budget_warns_then_stops() {
        let b = Budget { limit_tokens: 1000, warn_percent: 80 };
        assert_eq!(budget_state(&b, 500), BudgetState::Ok);
        assert_eq!(budget_state(&b, 800), BudgetState::Warn);
        assert_eq!(budget_state(&b, 1000), BudgetState::Stop);
        assert_eq!(budget_state(&Budget::default(), 10_000_000), BudgetState::Ok);
    }

    #[test]
    fn savings_compare_with_the_top_model() {
        assert_eq!(saved_tokens(1000, "opus"), 0);
        assert_eq!(saved_tokens(1000, ""), 0);
        assert_eq!(saved_tokens(1000, "unknown-model"), 0);
        assert!(saved_tokens(1000, "haiku") > saved_tokens(1000, "sonnet"));
        assert_eq!(saved_tokens(1500, "haiku"), 1400);
    }

    #[test]
    fn prompt_profile_is_sensible() {
        assert_eq!(profile_from_prompt("what is 2+2").kind, Kind::Quick);
        assert_eq!(profile_from_prompt("Please review the diff of this branch").kind, Kind::Review);
        assert_eq!(profile_from_prompt(&"implement the feature ".repeat(100)).size, Size::Large);
        assert!(profile_from_prompt("look at this screenshot.png").needs_vision);
    }

    /// The shape of the task that was taken for writing (23.12.2026): long, with a list, paths and a word about the changelog.
    const PROJECT_TASK: &str = "Zadanie od sesji głównej:\nBłąd w Desku 2.0.7: zlecona sesja dostała konto z wyczerpanym limitem i od razu padła.\n\n\
        Done when:\n- dobór trzyma się konta Kierownika, a gdy go nie ma, konta projektu;\n- „why” mówi, dlaczego wybrano to konto;\n\
        - są testy na każdy punkt, a testy Rust i interfejsu oraz typy przechodzą;\n- wszystko jest w commitach na gałęzi fix/desk2-delegation-account, wpis w CHANGELOG w [Unreleased].\n\n\
        Pracuj tylko w worktree /Users/kamil/projects/desk-worktrees/delegation-account. Zacznij od apps/desktop/src-tauri/src/delegation.rs, router.rs i lib/modelFit.ts. \
        Inna sesja buduje w tym czasie ekran „Makiety”. Porównaj z poprzednią poprawką, przejrzyj jej testy i uzupełnij dokumentację. Na koniec podsumuj krótko, co sprawdzone.";

    #[test]
    fn work_on_code_is_not_taken_for_writing_whatever_it_mentions() {
        let p = profile_from_prompt(PROJECT_TASK);
        assert_eq!((p.kind, p.needs_tools, p.needs_vision), (Kind::Code, true, false));
        assert_eq!(profile_from_prompt(&PROJECT_TASK.repeat(3)), Profile { kind: Kind::Code, size: Size::Large, needs_tools: true, needs_vision: false });
        for text in [
            "Popraw literówkę w nagłówku i dopisz to do CHANGELOG, zrób commit",
            "Napraw test w router.rs, potem wpis w changelog",
            "Dodaj przycisk na ekranie Makiety w routes/artifacts.tsx i zaktualizuj dokumentację",
            "Zmień kolor w chat.css, uruchom pnpm test i zrób commit; README bez zmian",
            "Fix the build on this branch and update the README",
        ] {
            let p = profile_from_prompt(text);
            assert_eq!((p.kind, p.size, p.needs_vision), (Kind::Code, Size::Small, false), "{text}");
        }
        // Three small fixes in one task are still work on code.
        assert_eq!(profile_from_prompt("Trzy krótkie poprawki: 1. odstęp w pasku, 2. napis „Zapisz” zamiast „Zapisz zmiany”, 3. ikona. Każda w osobnym commicie, z wpisem w changelog.").kind, Kind::Code);
    }

    #[test]
    fn writing_review_and_research_stay_what_they_are() {
        for (text, kind) in [
            ("Napisz e-mail do klienta o opóźnieniu dostawy", Kind::Writing),
            ("Przetłumacz README na angielski", Kind::Writing),
            ("Uzupełnij dokumentację o rozdział dla nowych pracowników", Kind::Writing),
            ("Podsumuj zmiany z ostatnich commitów i wyniki testów dla zarządu", Kind::Writing),
            ("Napisz dokumentację modułu płatności w docs/payments.md i zrób commit z testami", Kind::Writing),
            ("Przejrzyj zmiany na gałęzi feat/x, sprawdź testy i src/chat.rs", Kind::Review),
            ("Zbadaj, dlaczego test w src/chat.rs pada raz na dziesięć razy", Kind::Research),
            ("Ile to jest 2+2", Kind::Quick),
        ] {
            assert_eq!(profile_from_prompt(text).kind, kind, "{text}");
        }
        assert!(profile_from_prompt("Popraw układ w chat.css według zrzut.png").needs_vision);
        assert!(profile_from_prompt("Co jest na tym obrazie?").needs_vision);
    }

    #[test]
    fn the_limit_of_one_model_leaves_the_account_to_the_others() {
        let mut a = av(&["claude"], &[("account:x/opus", "limit 7d")]);
        a.accounts.insert("claude".into(), vec!["x".into()]);
        let d = route(&prof(Kind::Code, Size::Large), &default_rules(), &a, &[]).unwrap();
        assert_eq!((d.model.as_str(), d.account_id.as_str()), ("sonnet", "x"));
        assert!(a.account_spent("x", "").is_some() && a.account_spent("xy", "opus").is_none());
    }

    #[test]
    fn store_keeps_rules_log_and_savings() {
        let dir = tempfile::tempdir().unwrap();
        let a = av(&["claude"], &[]);
        let d = resolve(dir.path(), "bot-1", &prof(Kind::Quick, Size::Small), &a, &[], 5).unwrap();
        assert_eq!(d.model, "haiku");
        let s = record_run(dir.path(), "haiku", 1500).unwrap();
        assert_eq!(s.saved, 1400);
        let loaded = load(dir.path()).unwrap();
        assert_eq!(loaded.log.len(), 1);
        assert_eq!(loaded.log[0].who, "bot-1");
        set_rules(dir.path(), vec![rule(None, None, None, "codex", "", "")]).unwrap();
        assert_eq!(load(dir.path()).unwrap().rules.len(), 1);
        assert!(set_rules(dir.path(), vec![rule(None, None, None, "auto", "", "")]).is_err());
        assert_eq!(load(dir.path()).unwrap().savings.saved, 1400);
    }

    #[test]
    fn unreadable_store_does_not_replace_rules_or_budget_with_defaults() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(store_path(dir.path()), "not-json").unwrap();
        assert!(load(dir.path()).is_err());
        assert!(set_rules(dir.path(), default_rules()).is_err());
        assert!(budget_status(dir.path(), "bot-1", Budget::default()).is_err());
        assert_eq!(std::fs::read_to_string(store_path(dir.path())).unwrap(), "not-json");
    }

    #[test]
    fn task_kinds_fall_back_to_agy_and_codex_when_claude_is_spent() {
        let rules = default_rules();
        let claude_spent = av(&["claude", "codex", "agy"], &[("claude", "7d window full")]);
        let quick = route(&prof(Kind::Quick, Size::Small), &rules, &claude_spent, &[]).unwrap();
        assert_eq!(quick.agent, "agy");
        assert!(quick.reason.contains("pominięto") && quick.reason.contains("claude/haiku"), "{}", quick.reason);

        let no_agy = av(&["claude", "codex"], &[("claude", "7d window full")]);
        let quick_codex = route(&prof(Kind::Quick, Size::Small), &rules, &no_agy, &[]).unwrap();
        assert_eq!((quick_codex.agent.as_str(), quick_codex.effort.as_str()), ("codex", "low"));
        assert!(quick_codex.reason.contains("pominięto") && quick_codex.reason.contains("wykorzystany limit"), "{}", quick_codex.reason);

        let writing = route(&prof(Kind::Writing, Size::Medium), &rules, &claude_spent, &[]).unwrap();
        assert_eq!(writing.agent, "agy");
        let writing_codex = route(&prof(Kind::Writing, Size::Medium), &rules, &no_agy, &[]).unwrap();
        assert_eq!(writing_codex.agent, "codex");

        let review = route(&prof(Kind::Review, Size::Medium), &rules, &claude_spent, &[]).unwrap();
        assert_eq!(review.agent, "codex");
        let review_agy = route(&prof(Kind::Review, Size::Medium), &rules, &claude_spent, &["codex".into()]).unwrap();
        assert_eq!(review_agy.agent, "agy");

        let research = route(&prof(Kind::Research, Size::Medium), &rules, &claude_spent, &[]).unwrap();
        assert_eq!(research.agent, "agy");

        let big_code = route(&prof(Kind::Code, Size::Large), &rules, &claude_spent, &["codex".into()]).unwrap();
        assert_eq!(big_code.agent, "agy");
    }

    #[test]
    fn secondary_claude_account_is_tried_with_polish_reason_before_other_providers() {
        let mut a = av(&["claude", "codex", "agy"], &[]);
        a.accounts.insert("claude".into(), vec!["claude-default".into(), "claude-firma2".into()]);
        a.accounts.insert("codex".into(), vec!["codex-default".into()]);
        a.spent.insert("account:claude-default".into(), "7d window full".into());

        let d = route(&prof(Kind::Code, Size::Medium), &default_rules(), &a, &[]).unwrap();
        assert_eq!((d.agent.as_str(), d.account_id.as_str()), ("claude", "claude-firma2"));
        assert!(d.reason.contains("claude-firma2") && d.reason.contains("pominięto") && d.reason.contains("claude-default"), "{}", d.reason);

        a.spent.insert("account:claude-firma2".into(), "5h window full".into());
        let next = route(&prof(Kind::Code, Size::Medium), &default_rules(), &a, &[]).unwrap();
        assert_eq!((next.agent.as_str(), next.account_id.as_str()), ("codex", "codex-default"));
        assert!(next.reason.contains("pominięto") && next.reason.contains("wykorzystany limit konta"), "{}", next.reason);
    }

    #[test]
    fn limit_error_patterns_catch_weekly_and_reset_messages() {
        assert!(is_limit_error("You've hit your weekly limit · resets Fri 10:00"));
        assert!(is_limit_error("You've hit your limit · resets 11pm"));
        assert!(is_limit_error("credits_required"));
        assert!(is_limit_error("Limit resets in 3 hours"));
        assert!(!is_limit_error("connection reset by peer"));
        assert!(!is_limit_error("unexpected token"));
    }

    #[test]
    fn vision_and_small_code_use_strong_models_not_haiku() {
        let a = av(&["claude", "codex", "gemini", "agy"], &[]);
        let rules = default_rules();
        let vis = route(&Profile { kind: Kind::Quick, size: Size::Small, needs_tools: false, needs_vision: true }, &rules, &a, &[]).unwrap();
        assert_eq!((vis.agent.as_str(), vis.model.as_str()), ("claude", "sonnet"));

        let small_code = route(&prof(Kind::Code, Size::Small), &rules, &a, &[]).unwrap();
        assert_eq!((small_code.agent.as_str(), small_code.model.as_str()), ("claude", "sonnet"));
        assert_eq!(profile_from_prompt("popraw kolor przycisku w chat.css").kind, Kind::Code);
    }

    #[test]
    fn legacy_non_custom_store_upgrades_to_builtin_rules_v3() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = serde_json::json!({
            "rules": [{ "kind": "quick", "agent": "claude", "model": "haiku" }],
            "rulesVersion": 2,
            "customRules": false,
            "log": [],
            "savings": { "tokens": 500, "saved": 400 },
            "ledger": {}
        });
        std::fs::write(store_path(dir.path()), legacy.to_string()).unwrap();
        let upgraded = load(dir.path()).unwrap();
        assert_eq!(upgraded.rules_version, BUILTIN_RULES_VERSION);
        assert_eq!(upgraded.rules, default_rules());
        assert!(upgraded.rules.iter().any(|r| r.agent == "mistral-vibe"));
        assert_eq!(upgraded.savings.saved, 400);
    }

    #[test]
    fn custom_rules_are_never_overwritten_on_version_upgrade() {
        let dir = tempfile::tempdir().unwrap();
        let custom_rule = rule(Some(Kind::Code), None, None, "codex", "", "high");
        let saved = serde_json::json!({
            "rules": [custom_rule],
            "rulesVersion": 2,
            "customRules": true,
            "log": [],
            "savings": { "tokens": 0, "saved": 0 },
            "ledger": {}
        });
        std::fs::write(store_path(dir.path()), saved.to_string()).unwrap();
        let loaded = load(dir.path()).unwrap();
        assert!(loaded.custom_rules);
        assert_eq!(loaded.rules_version, 2);
        assert_eq!(loaded.rules.len(), 1);
        assert_eq!(loaded.rules[0].agent, "codex");
    }

    #[test]
    fn mistral_vibe_supports_tools_not_vision_and_fits_appropriate_default_rules() {
        assert!(uses_tools("mistral-vibe"));
        assert!(!sees_images("mistral-vibe"));
        let rules = default_rules();
        let only_vibe = av(&["mistral-vibe"], &[]);
        // Code small/medium, review, writing, quick -> Mistral Vibe can take them (with tools).
        for p in [
            Profile { kind: Kind::Code, size: Size::Small, needs_tools: true, needs_vision: false },
            Profile { kind: Kind::Code, size: Size::Medium, needs_tools: true, needs_vision: false },
            Profile { kind: Kind::Review, size: Size::Medium, needs_tools: true, needs_vision: false },
            Profile { kind: Kind::Writing, size: Size::Medium, needs_tools: false, needs_vision: false },
            Profile { kind: Kind::Quick, size: Size::Small, needs_tools: false, needs_vision: false },
        ] {
            assert_eq!(route(&p, &rules, &only_vibe, &[]).unwrap().agent, "mistral-vibe", "{p:?}");
        }
        // Vision task skips Mistral Vibe.
        let vision = Profile { kind: Kind::Code, size: Size::Small, needs_tools: true, needs_vision: true };
        let err = route(&vision, &rules, &only_vibe, &[]).unwrap_err();
        assert!(err.contains("nie obsługuje obrazów"), "{err}");
        // Plain Auto outside Manager keeps deterministic order: Claude first when available.
        let all = av(&["claude", "codex", "agy", "mistral-vibe"], &[]);
        let d = route(&Profile { kind: Kind::Code, size: Size::Medium, needs_tools: true, needs_vision: false }, &rules, &all, &[]).unwrap();
        assert_eq!((d.agent.as_str(), d.model.as_str()), ("claude", "sonnet"));
    }
}
