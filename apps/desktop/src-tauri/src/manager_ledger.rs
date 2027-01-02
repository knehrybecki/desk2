//! Persistent task ledger and standing rules ("Od teraz...") for Manager sessions.
//!
//! Kept in Desk's own support folder (`manager-ledger.json`), never inside a project repo.
//! Desk updates the ledger from real events (`open_session`, `send_task`, status changes,
//! adoption/detachment) — the model never owns this state.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

pub const EVENT: &str = "manager-ledger://changed";
pub const MAX_RULE_CHARS: usize = 180;
pub const MAX_CONTEXT_BYTES: usize = 1000;
pub const MAX_OPEN_SESSIONS: usize = 12;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskStatus {
    Ordered,
    Working,
    Waiting,
    Error,
    Done,
    Merged,
    Released,
}

impl TaskStatus {
    pub fn is_open(self) -> bool {
        matches!(self, Self::Ordered | Self::Working | Self::Waiting | Self::Error)
    }

    pub fn label_pl(self) -> &'static str {
        match self {
            Self::Ordered => "zlecone",
            Self::Working => "w trakcie",
            Self::Waiting => "czeka na decyzję",
            Self::Error => "błąd",
            Self::Done => "gotowe",
            Self::Merged => "scalone",
            Self::Released => "wydane",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleScope {
    ManagerOnly,
    ManagerAndSubsessions,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerTask {
    pub id: String,
    pub slug: String,
    pub title: String,
    #[serde(default)]
    pub branch: String,
    #[serde(default)]
    pub agent: String,
    #[serde(default)]
    pub model: String,
    pub status: TaskStatus,
    #[serde(default)]
    pub adopted: bool,
    #[serde(default)]
    pub summary: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagerRule {
    pub id: String,
    pub text: String,
    pub scope: RuleScope,
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ManagerRecord {
    project: String,
    tasks: Vec<LedgerTask>,
    rules: Vec<ManagerRule>,
    revision: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Data {
    version: u32,
    managers: BTreeMap<String, ManagerRecord>,
}

impl Default for Data {
    fn default() -> Self {
        Self { version: 1, managers: BTreeMap::new() }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimilarTask {
    pub slug: String,
    pub title: String,
    pub status: TaskStatus,
    pub branch: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerView {
    pub manager_slug: String,
    pub tasks: Vec<LedgerTask>,
    pub rules: Vec<ManagerRule>,
    pub open_count: usize,
    pub limit: usize,
    pub context_bytes: usize,
    pub max_context_bytes: usize,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn next_id(prefix: &str) -> String {
    format!("{prefix}-{}-{:08x}", now_ms(), rand::random::<u32>())
}

fn folded(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .map(|c| match c {
            'ą' => 'a',
            'ć' => 'c',
            'ę' => 'e',
            'ł' => 'l',
            'ń' => 'n',
            'ó' => 'o',
            'ś' => 's',
            'ź' | 'ż' => 'z',
            c => c,
        })
        .collect()
}

fn tokens(text: &str) -> HashSet<String> {
    folded(text)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 3)
        .map(String::from)
        .collect()
}

fn unseen(c: char) -> bool {
    c.is_control()
        || matches!(
            c as u32,
            0xAD | 0x200B..=0x200F | 0x2028..=0x202E | 0x2060..=0x206F | 0xFEFF
        )
}

fn looks_secret(text: &str) -> bool {
    if text.contains("[REDACTED]") || crate::automations::redact(text) != text {
        return true;
    }
    let f = folded(text);
    ["haslo", "password", "token", "sekret", "secret", "api_key", "api-key", "private key"]
        .iter()
        .any(|k| {
            f.match_indices(k).any(|(at, _)| {
                let rest = f[at + k.len()..].trim_start();
                rest.strip_prefix([':', '=']).is_some_and(|v| !v.trim().is_empty())
            })
        })
}

pub fn validate_rule_text(raw: &str) -> Result<String, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("Podaj treść zasady.".into());
    }
    if text.chars().count() > MAX_RULE_CHARS {
        return Err(format!("Skróć zasadę do {MAX_RULE_CHARS} znaków."));
    }
    if text.chars().any(unseen) {
        return Err("Użyj jednej linii bez znaków sterujących.".into());
    }
    if looks_secret(text) {
        return Err("Zasada wygląda jak sekret — nie można jej zapisać.".into());
    }
    Ok(text.to_string())
}

pub struct Store {
    path: PathBuf,
    data: Mutex<Option<Data>>,
}

impl Store {
    pub fn new(path: PathBuf) -> Self {
        Self { path, data: Mutex::default() }
    }

    fn load_locked<'a>(&self, guard: &'a mut Option<Data>) -> Result<&'a mut Data, String> {
        if guard.is_none() {
            let loaded = match std::fs::read(&self.path) {
                Ok(bytes) => {
                    let parsed: Data = serde_json::from_slice(&bytes)
                        .map_err(|e| format!("Nie udało się odczytać listy Kierownika: {e}"))?;
                    if parsed.version != 1 {
                        return Err("Plik listy Kierownika pochodzi z nowszej wersji Deska.".into());
                    }
                    parsed
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Data::default(),
                Err(e) => return Err(format!("Nie udało się odczytać listy Kierownika: {e}")),
            };
            *guard = Some(loaded);
        }
        Ok(guard.as_mut().unwrap())
    }

    fn save(&self, data: &Data) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let bytes = serde_json::to_vec_pretty(data).map_err(|e| e.to_string())?;
        std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &self.path).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn view(&self, manager_slug: &str) -> Result<LedgerView, String> {
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let data = self.load_locked(&mut g)?;
        let rec = data.managers.get(manager_slug).cloned().unwrap_or_default();
        let open_count = rec.tasks.iter().filter(|t| t.status.is_open()).count();
        let block = format_compact_block(&rec);
        Ok(LedgerView {
            manager_slug: manager_slug.into(),
            tasks: rec.tasks,
            rules: rec.rules,
            open_count,
            limit: MAX_OPEN_SESSIONS,
            context_bytes: block.len(),
            max_context_bytes: MAX_CONTEXT_BYTES,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_open(
        &self,
        manager_slug: &str,
        project_root: &str,
        slug: &str,
        title: &str,
        branch: &str,
        agent: &str,
        model: &str,
        adopted: bool,
        summary: &str,
    ) -> Result<(), String> {
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let data = self.load_locked(&mut g)?;
        let rec = data.managers.entry(manager_slug.into()).or_default();
        if !project_root.is_empty() {
            rec.project = project_root.into();
        }
        let ts = now_ms();
        if let Some(existing) = rec.tasks.iter_mut().find(|t| t.slug == slug) {
            existing.title = title.into();
            existing.branch = branch.into();
            existing.agent = agent.into();
            existing.model = model.into();
            existing.adopted = existing.adopted || adopted;
            if !summary.is_empty() {
                existing.summary = summary.into();
            }
            existing.updated_at_ms = ts;
        } else {
            rec.tasks.insert(
                0,
                LedgerTask {
                    id: next_id("task"),
                    slug: slug.into(),
                    title: title.into(),
                    branch: branch.into(),
                    agent: agent.into(),
                    model: model.into(),
                    status: if adopted { TaskStatus::Working } else { TaskStatus::Ordered },
                    adopted,
                    summary: summary.into(),
                    created_at_ms: ts,
                    updated_at_ms: ts,
                },
            );
        }
        rec.revision += 1;
        self.save(data)
    }

    pub fn record_send_task(&self, manager_slug: &str, slug: &str, summary: &str) -> Result<(), String> {
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let data = self.load_locked(&mut g)?;
        if let Some(rec) = data.managers.get_mut(manager_slug) {
            if let Some(task) = rec.tasks.iter_mut().find(|t| t.slug == slug) {
                task.status = TaskStatus::Working;
                if !summary.is_empty() {
                    task.summary = summary.chars().take(160).collect();
                }
                task.updated_at_ms = now_ms();
                rec.revision += 1;
                return self.save(data);
            }
        }
        Ok(())
    }

    pub fn record_status(&self, slug: &str, status: TaskStatus, summary: Option<&str>) -> Result<(), String> {
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let data = self.load_locked(&mut g)?;
        let mut changed = false;
        for rec in data.managers.values_mut() {
            if let Some(task) = rec.tasks.iter_mut().find(|t| t.slug == slug) {
                task.status = status;
                if let Some(s) = summary.filter(|s| !s.is_empty()) {
                    task.summary = s.chars().take(160).collect();
                }
                task.updated_at_ms = now_ms();
                rec.revision += 1;
                changed = true;
            }
        }
        if changed {
            self.save(data)?;
        }
        Ok(())
    }

    pub fn detach(&self, manager_slug: &str, slug: &str) -> Result<(), String> {
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let data = self.load_locked(&mut g)?;
        if let Some(rec) = data.managers.get_mut(manager_slug) {
            rec.tasks.retain(|t| t.slug != slug);
            rec.revision += 1;
            self.save(data)?;
        }
        Ok(())
    }

    pub fn is_adopted(&self, manager_slug: &str, slug: &str) -> bool {
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let Ok(data) = self.load_locked(&mut g) else {
            return false;
        };
        data.managers
            .get(manager_slug)
            .and_then(|r| r.tasks.iter().find(|t| t.slug == slug))
            .is_some_and(|t| t.adopted)
    }

    pub fn find_similar_open(&self, manager_slug: &str, candidate: &str) -> Option<SimilarTask> {
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let data = self.load_locked(&mut g).ok()?;
        let rec = data.managers.get(manager_slug)?;
        let cand_tokens = tokens(candidate);
        if cand_tokens.is_empty() {
            return None;
        }
        for task in rec.tasks.iter().filter(|t| t.status.is_open()) {
            let task_tokens = tokens(&format!("{} {}", task.title, task.summary));
            if task_tokens.is_empty() {
                continue;
            }
            let common = cand_tokens
                .iter()
                .filter(|c| {
                    task_tokens.contains(*c)
                        || (c.len() >= 5
                            && task_tokens.iter().any(|t| {
                                t.len() >= 5
                                    && c.chars().take(5).eq(t.chars().take(5))
                            }))
                })
                .count();
            let denom = cand_tokens.len().min(task_tokens.len());
            if denom > 0 && common * 2 >= denom {
                return Some(SimilarTask {
                    slug: task.slug.clone(),
                    title: task.title.clone(),
                    status: task.status,
                    branch: task.branch.clone(),
                });
            }
        }
        None
    }

    pub fn add_rule(
        &self,
        manager_slug: &str,
        project_root: &str,
        raw_text: &str,
        scope: RuleScope,
    ) -> Result<ManagerRule, String> {
        let text = validate_rule_text(raw_text)?;
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let data = self.load_locked(&mut g)?;
        let rec = data.managers.entry(manager_slug.into()).or_default();
        if !project_root.is_empty() {
            rec.project = project_root.into();
        }
        let f_new = folded(&text);
        if rec.rules.iter().any(|r| folded(&r.text) == f_new) {
            return Err("Ta zasada jest już zapisana.".into());
        }
        let rule = ManagerRule {
            id: next_id("rule"),
            text,
            scope,
            created_at_ms: now_ms(),
        };
        rec.rules.insert(0, rule.clone());
        rec.revision += 1;
        self.save(data)?;
        Ok(rule)
    }

    pub fn remove_rule(&self, manager_slug: &str, rule_id: &str) -> Result<(), String> {
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let data = self.load_locked(&mut g)?;
        if let Some(rec) = data.managers.get_mut(manager_slug) {
            rec.rules.retain(|r| r.id != rule_id);
            rec.revision += 1;
            self.save(data)?;
        }
        Ok(())
    }

    /// Compact block injected into a Manager session after restart, compaction, or account switch.
    pub fn compact_context_block(&self, manager_slug: &str) -> String {
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let Ok(data) = self.load_locked(&mut g) else {
            return String::new();
        };
        let Some(rec) = data.managers.get(manager_slug) else {
            return String::new();
        };
        format_compact_block(rec)
    }

    /// Rules with `ManagerAndSubsessions` scope for a project (including all its git worktrees).
    pub fn subsession_rules_block(&self, folder: &Path) -> String {
        let Some(project) = crate::project_memory::project_of(folder) else {
            return String::new();
        };
        let mut g = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let Ok(data) = self.load_locked(&mut g) else {
            return String::new();
        };
        let mut lines = Vec::new();
        for rec in data.managers.values().filter(|r| r.project == project) {
            for rule in rec.rules.iter().filter(|r| r.scope == RuleScope::ManagerAndSubsessions) {
                lines.push(format!("- {}", rule.text));
            }
        }
        if lines.is_empty() {
            return String::new();
        }
        format!(
            "{}\nStałe zasady Kierownika dla podsesji:\n{}\n{}",
            crate::conversations::NOTE_START,
            lines.join("\n"),
            crate::conversations::NOTE_END
        )
    }
}

fn format_compact_block(rec: &ManagerRecord) -> String {
    if rec.tasks.is_empty() && rec.rules.is_empty() {
        return String::new();
    }
    let mut out = String::from("Trwała lista Kierownika (stan prowadzony przez Desk):");
    for task in rec.tasks.iter().filter(|t| t.status.is_open()).take(MAX_OPEN_SESSIONS) {
        let adopted = if task.adopted { ", oddana" } else { "" };
        let line = format!("\n- [{}] {}: {}{}", task.status.label_pl(), task.slug, task.title, adopted);
        if out.len() + line.len() > MAX_CONTEXT_BYTES - 80 {
            break;
        }
        out.push_str(&line);
    }
    for task in rec.tasks.iter().filter(|t| !t.status.is_open()).take(3) {
        let line = format!("\n- [{}] {}: {}", task.status.label_pl(), task.slug, task.title);
        if out.len() + line.len() > MAX_CONTEXT_BYTES - 80 {
            break;
        }
        out.push_str(&line);
    }
    if !rec.rules.is_empty() {
        let head = "\nZasady „Od teraz…”:";
        if out.len() + head.len() < MAX_CONTEXT_BYTES {
            out.push_str(head);
            for rule in &rec.rules {
                let scope = match rule.scope {
                    RuleScope::ManagerOnly => "Kierownik",
                    RuleScope::ManagerAndSubsessions => "Kierownik+podsesje",
                };
                let line = format!("\n- ({scope}) {}", rule.text);
                if out.len() + line.len() > MAX_CONTEXT_BYTES {
                    break;
                }
                out.push_str(&line);
            }
        }
    }
    format!("{}\n{}\n{}", crate::conversations::NOTE_START, out, crate::conversations::NOTE_END)
}

pub struct AppLedger(pub Arc<Store>);

pub fn setup(app: &AppHandle, support: &Path) {
    app.manage(AppLedger(Arc::new(Store::new(support.join("manager-ledger.json")))));
}

pub fn before_subsession_task(app: &AppHandle, folder: &Path, text: String) -> String {
    let Some(ledger) = app.try_state::<AppLedger>() else {
        return text;
    };
    let block = ledger.0.subsession_rules_block(folder);
    if block.is_empty() {
        text
    } else {
        format!("{block}\n\n{text}")
    }
}

fn emit_changed(app: &AppHandle) {
    let _ = app.emit(EVENT, ());
}

#[tauri::command]
pub fn manager_ledger_view(
    lock: State<crate::lock::Lock>,
    ledger: State<AppLedger>,
    manager_slug: String,
) -> Result<LedgerView, String> {
    if lock.is_locked() {
        return Err("Desk jest zablokowany.".into());
    }
    ledger.0.view(&manager_slug)
}

#[tauri::command]
pub fn manager_rule_add(
    app: AppHandle,
    lock: State<crate::lock::Lock>,
    ledger: State<AppLedger>,
    manager_slug: String,
    project_path: String,
    text: String,
    scope: RuleScope,
) -> Result<ManagerRule, String> {
    if lock.is_locked() {
        return Err("Desk jest zablokowany.".into());
    }
    let project = crate::project_memory::project_of(Path::new(&project_path)).unwrap_or(project_path);
    let rule = ledger.0.add_rule(&manager_slug, &project, &text, scope)?;
    emit_changed(&app);
    Ok(rule)
}

#[tauri::command]
pub fn manager_rule_remove(
    app: AppHandle,
    lock: State<crate::lock::Lock>,
    ledger: State<AppLedger>,
    manager_slug: String,
    rule_id: String,
) -> Result<(), String> {
    if lock.is_locked() {
        return Err("Desk jest zablokowany.".into());
    }
    ledger.0.remove_rule(&manager_slug, &rule_id)?;
    emit_changed(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path().join("manager-ledger.json"));
        (dir, store)
    }

    #[test]
    fn compact_context_stays_within_budget_and_survives_reload() {
        let (dir, store) = temp_store();
        for i in 0..15 {
            store
                .record_open("mgr-1", "/p/app", &format!("s-{i}"), &format!("Zadanie numer {i} z dłuższym opisem"), "wf/a", "codex", "gpt-5", false, "")
                .unwrap();
        }
        store
            .add_rule("mgr-1", "/p/app", "Przed scaleniem uruchamiaj pnpm check:changed", RuleScope::ManagerAndSubsessions)
            .unwrap();

        let reloaded = Store::new(dir.path().join("manager-ledger.json"));
        let block = reloaded.compact_context_block("mgr-1");
        assert!(block.contains("Trwała lista Kierownika"));
        assert!(block.len() <= MAX_CONTEXT_BYTES + 80);
    }

    #[test]
    fn duplicate_detection_finds_similar_open_task() {
        let (_dir, store) = temp_store();
        store
            .record_open("mgr-1", "/p/app", "s-pag", "Poprawka paginacji listy zamówień", "wf/pag", "codex", "gpt-5", false, "")
            .unwrap();
        let hit = store.find_similar_open("mgr-1", "Napraw paginację zamówień w panelu");
        assert!(hit.is_some());
        assert_eq!(hit.unwrap().slug, "s-pag");
    }

    #[test]
    fn rules_block_secrets_and_track_adopted_flag() {
        let (_dir, store) = temp_store();
        assert!(store.add_rule("mgr-1", "/p/app", "api_key: sk-1234567890", RuleScope::ManagerOnly).is_err());

        store
            .record_open("mgr-1", "/p/app", "s-ext", "Refaktor cache API", "main", "codex", "gpt-5", true, "Krótkie streszczenie")
            .unwrap();
        assert!(store.is_adopted("mgr-1", "s-ext"));
        store.detach("mgr-1", "s-ext").unwrap();
        assert!(!store.is_adopted("mgr-1", "s-ext"));
    }
}
