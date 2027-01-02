//! Project-wide rules ("Własne zakazy projektu") enforced for every agent working in a project.
//!
//! Rules live in Desk's private support folder (`project-rules.json`), never inside the repository, so a foreign branch,
//! checkout, or symlink cannot weaken or replace them. Every change also writes an atomic read-only snapshot into
//! `desk2-runtime/brake/rules/<hash>.json` (already protected by `Place::guarded`) so the Claude `PreToolUse` hook can
//! enforce rules even when Desk is not running.
//!
//! Only the owner can add, edit, toggle, remove, or approve rules in an unlocked Desk window. Agents can only submit a
//! proposal via the `propose_project_rule` MCP tool, which waits in the owner's approval queue.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

pub const EVENT: &str = "project-rules://changed";
pub const VIOLATION_EVENT: &str = "project-rules://violation";
pub const TOOL: &str = "propose_project_rule";
const MAX_NAME_CHARS: usize = 160;
const MAX_PATTERNS: usize = 20;
const MAX_PENDING: usize = 10;
const PROPOSE_MOST: usize = 5;
const PROPOSE_EVERY: Duration = Duration::from_secs(600);
const OWNER: &str = "owner";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuleKind {
    File,
    Command,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRule {
    pub id: String,
    pub name: String,
    pub kind: RuleKind,
    #[serde(default)]
    pub patterns: Vec<String>,
    #[serde(default)]
    pub exceptions: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub by: String,
    #[serde(default)]
    pub created_at_ms: i64,
    #[serde(default)]
    pub hits: u64,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub id: String,
    pub name: String,
    pub kind: RuleKind,
    #[serde(default)]
    pub patterns: Vec<String>,
    #[serde(default)]
    pub exceptions: Vec<String>,
    #[serde(default)]
    pub reason: String,
    pub by: String,
    #[serde(default)]
    pub source: String,
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ProjectEntry {
    rules: Vec<ProjectRule>,
    pending: Vec<Proposal>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Data {
    version: u32,
    projects: BTreeMap<String, ProjectEntry>,
}

impl Default for Data {
    fn default() -> Self {
        Self { version: 1, projects: BTreeMap::new() }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Snapshot {
    version: u32,
    project: String,
    rules: Vec<ProjectRule>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub project: String,
    pub rules: Vec<ProjectRule>,
    pub pending: Vec<Proposal>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleDraft {
    pub id: Option<String>,
    pub name: String,
    pub kind: RuleKind,
    #[serde(default)]
    pub patterns: Vec<String>,
    #[serde(default)]
    pub exceptions: Vec<String>,
}

/// Deterministic 64-bit FNV-1a hash in lowercase hex for snapshot filenames.
pub fn project_hash(project_key: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in project_key.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

/// Resolves a folder (including any git worktree) to the canonical root key of the project.
pub fn project_key(folder: &Path) -> Option<String> {
    if folder.as_os_str().is_empty() {
        return None;
    }
    let canonical = std::fs::canonicalize(folder).unwrap_or_else(|_| folder.to_path_buf());
    let home = crate::env::home();
    let root = crate::discovery::project_of(&canonical, &home)
        .map(PathBuf::from)
        .and_then(|p| std::fs::canonicalize(&p).ok().or(Some(p)))
        .unwrap_or(canonical);
    let mut s = root.to_string_lossy().replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    Some(s)
}

pub fn snapshot_dir(runtime: &Path) -> PathBuf {
    runtime.join("brake").join("rules")
}

pub fn snapshot_path(runtime: &Path, project_key: &str) -> PathBuf {
    snapshot_dir(runtime).join(format!("{}.json", project_hash(project_key)))
}

/// Loads enabled rules for `project_root` from the runtime snapshot. Safe to call from `desk --desk-brake`.
pub fn load_snapshot(runtime: &Path, project_root: &Path) -> Vec<ProjectRule> {
    let Some(key) = project_key(project_root) else {
        return Vec::new();
    };
    let path = snapshot_path(runtime, &key);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    let Ok(snap) = serde_json::from_str::<Snapshot>(&text) else {
        return Vec::new();
    };
    snap.rules.into_iter().filter(|r| r.enabled).collect()
}

/// Normalizes a relative path for glob matching. Rejects absolute paths and `..` traversal.
pub fn normalize_rel_path(path: &str) -> Option<String> {
    let replaced = path.replace('\\', "/");
    let p = Path::new(&replaced);
    if p.is_absolute() {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for comp in p.components() {
        match comp {
            Component::CurDir => {}
            Component::Normal(s) => {
                let seg = s.to_str()?;
                if !seg.is_empty() {
                    parts.push(seg);
                }
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

/// Glob matching supporting `*` (within segment), `**` (across segments), and `?` (single char).
pub fn glob_match(pattern: &str, text: &str) -> bool {
    let pat_segs: Vec<&str> = pattern.trim().trim_start_matches('!').split('/').filter(|s| !s.is_empty()).collect();
    let txt_segs: Vec<&str> = text.split('/').filter(|s| !s.is_empty()).collect();
    match_segments(&pat_segs, &txt_segs)
}

fn match_segments(pat: &[&str], txt: &[&str]) -> bool {
    match (pat.first(), txt.first()) {
        (None, None) => true,
        (Some(&"**"), _) => {
            match_segments(&pat[1..], txt) || (!txt.is_empty() && match_segments(pat, &txt[1..]))
        }
        (Some(p), Some(t)) => match_wildcard(p, t) && match_segments(&pat[1..], &txt[1..]),
        _ => false,
    }
}

fn match_wildcard(pat: &str, txt: &str) -> bool {
    let p: Vec<char> = pat.chars().collect();
    let t: Vec<char> = txt.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_p, mut star_t) = (None::<usize>, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_p = Some(pi);
            pi += 1;
            star_t = ti;
        } else if let Some(sp) = star_p {
            pi = sp + 1;
            star_t += 1;
            ti = star_t;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

impl ProjectRule {
    /// Checks whether a project-relative file path violates this rule.
    pub fn matches_file(&self, rel_path: &str) -> bool {
        if !self.enabled || self.kind != RuleKind::File {
            return false;
        }
        let Some(norm) = normalize_rel_path(rel_path) else {
            return false;
        };
        let included = self.patterns.iter().any(|p| glob_match(p, &norm));
        if !included {
            return false;
        }
        let excluded = self.exceptions.iter().any(|ex| glob_match(ex, &norm));
        !excluded
    }

    /// Checks whether a parsed command (`program` + `args`) violates this command rule.
    /// Each pattern is space-separated tokens: the first token is the program name, and every following token must
    /// appear in `args` (in order for positional subcommands, or anywhere for flags starting with `-`).
    pub fn matches_command(&self, program: &str, args: &[String]) -> bool {
        if !self.enabled || self.kind != RuleKind::Command {
            return false;
        }
        let prog = program.rsplit(['/', '\\']).next().unwrap_or(program).to_lowercase();
        let prog = prog.strip_suffix(".exe").unwrap_or(&prog);
        self.patterns.iter().any(|pat| {
            let tokens: Vec<&str> = pat.split_whitespace().collect();
            let Some((first, rest)) = tokens.split_first() else {
                return false;
            };
            if first.to_lowercase() != prog {
                return false;
            }
            let mut pos_idx = 0usize;
            for tok in rest {
                if tok.starts_with('-') {
                    if !args.iter().any(|a| a == tok || a.starts_with(&format!("{tok}="))) {
                        return false;
                    }
                } else {
                    let Some(found) = args[pos_idx..].iter().position(|a| a == tok) else {
                        return false;
                    };
                    pos_idx += found + 1;
                }
            }
            true
        })
    }
}

fn validate_patterns(kind: RuleKind, patterns: &[String], exceptions: &[String]) -> Result<(Vec<String>, Vec<String>), String> {
    let clean_list = |items: &[String]| -> Vec<String> {
        items.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
    };
    let pats = clean_list(patterns);
    let excs = clean_list(exceptions);
    if pats.is_empty() {
        return Err(tr!("Podaj co najmniej jeden wzorzec reguły.", "Provide at least one rule pattern.").into());
    }
    if pats.len() > MAX_PATTERNS || excs.len() > MAX_PATTERNS {
        return Err(tr!("Za dużo wzorców w jednej regule.", "Too many patterns in one rule.").into());
    }
    if kind == RuleKind::File {
        for p in pats.iter().chain(excs.iter()) {
            let raw = p.trim_start_matches('!');
            if raw.starts_with('/') || raw.starts_with('\\') || raw.contains("..") {
                return Err(tr!("Wzorzec ścieżki musi być względny względem projektu (bez „..”).", "Path pattern must be relative to the project (no '..').").into());
            }
        }
    }
    Ok((pats, excs))
}

fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension(format!("{}.{}.tmp", std::process::id(), now_ms()));
    std::fs::write(&tmp, text)?;
    std::fs::rename(tmp, path)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn new_id() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("pr-{}-{n}", now_ms())
}

pub struct Store {
    path: PathBuf,
    runtime: PathBuf,
    lock: Mutex<()>,
    proposed: Mutex<HashMap<String, Vec<Instant>>>,
}

impl Store {
    pub fn new(support: &Path, runtime: &Path) -> Self {
        Self {
            path: support.join("project-rules.json"),
            runtime: runtime.to_path_buf(),
            lock: Mutex::new(()),
            proposed: Mutex::new(HashMap::new()),
        }
    }

    fn read_data(&self) -> Result<Data, String> {
        if !self.path.exists() {
            return Ok(Data::default());
        }
        let text = std::fs::read_to_string(&self.path)
            .map_err(|e| format!("Cannot read project-rules.json: {e}"))?;
        serde_json::from_str::<Data>(&text)
            .map_err(|e| format!("project-rules.json is damaged and will not be overwritten: {e}"))
    }

    fn write_data_and_snapshot(&self, data: &Data, project: &str) -> Result<(), String> {
        let body = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
        write_atomic(&self.path, &body).map_err(|e| e.to_string())?;
        let rules = data
            .projects
            .get(project)
            .map(|e| e.rules.iter().filter(|r| r.enabled).cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        let snap = Snapshot { version: 1, project: project.to_string(), rules };
        let snap_body = serde_json::to_string(&snap).map_err(|e| e.to_string())?;
        write_atomic(&snapshot_path(&self.runtime, project), &snap_body).map_err(|e| e.to_string())
    }

    pub fn view(&self, project: &str) -> Result<View, String> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let data = self.read_data()?;
        let entry = data.projects.get(project).cloned().unwrap_or_default();
        Ok(View { project: project.to_string(), rules: entry.rules, pending: entry.pending })
    }

    pub fn save(&self, project: &str, draft: RuleDraft) -> Result<View, String> {
        let name = draft.name.trim().to_string();
        if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
            return Err(tr!("Podaj krótką nazwę zakazu (1–160 znaków).", "Provide a short rule name (1–160 chars).").into());
        }
        let (patterns, exceptions) = validate_patterns(draft.kind, &draft.patterns, &draft.exceptions)?;
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut data = self.read_data()?;
        let entry = data.projects.entry(project.to_string()).or_default();
        if let Some(id) = draft.id {
            if let Some(existing) = entry.rules.iter_mut().find(|r| r.id == id) {
                existing.name = name;
                existing.kind = draft.kind;
                existing.patterns = patterns;
                existing.exceptions = exceptions;
            } else {
                return Err(tr!("Nie znaleziono reguły.", "Rule not found.").into());
            }
        } else {
            entry.rules.insert(
                0,
                ProjectRule {
                    id: new_id(),
                    name,
                    kind: draft.kind,
                    patterns,
                    exceptions,
                    enabled: true,
                    by: OWNER.into(),
                    created_at_ms: now_ms(),
                    hits: 0,
                },
            );
        }
        self.write_data_and_snapshot(&data, project)?;
        let e = data.projects.get(project).cloned().unwrap_or_default();
        Ok(View { project: project.to_string(), rules: e.rules, pending: e.pending })
    }

    pub fn toggle(&self, project: &str, id: &str, enabled: bool) -> Result<View, String> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut data = self.read_data()?;
        let entry = data.projects.entry(project.to_string()).or_default();
        let rule = entry.rules.iter_mut().find(|r| r.id == id).ok_or_else(|| tr!("Nie znaleziono reguły.", "Rule not found."))?;
        rule.enabled = enabled;
        self.write_data_and_snapshot(&data, project)?;
        let e = data.projects.get(project).cloned().unwrap_or_default();
        Ok(View { project: project.to_string(), rules: e.rules, pending: e.pending })
    }

    pub fn remove(&self, project: &str, id: &str) -> Result<View, String> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut data = self.read_data()?;
        let entry = data.projects.entry(project.to_string()).or_default();
        let before = entry.rules.len();
        entry.rules.retain(|r| r.id != id);
        if entry.rules.len() == before {
            return Err(tr!("Nie znaleziono reguły.", "Rule not found.").into());
        }
        self.write_data_and_snapshot(&data, project)?;
        let e = data.projects.get(project).cloned().unwrap_or_default();
        Ok(View { project: project.to_string(), rules: e.rules, pending: e.pending })
    }

    pub fn approve(&self, project: &str, id: &str) -> Result<View, String> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut data = self.read_data()?;
        let entry = data.projects.entry(project.to_string()).or_default();
        let idx = entry.pending.iter().position(|p| p.id == id).ok_or_else(|| tr!("Nie znaleziono propozycji.", "Proposal not found."))?;
        let prop = entry.pending.remove(idx);
        entry.rules.insert(
            0,
            ProjectRule {
                id: new_id(),
                name: prop.name,
                kind: prop.kind,
                patterns: prop.patterns,
                exceptions: prop.exceptions,
                enabled: true,
                by: prop.by,
                created_at_ms: now_ms(),
                hits: 0,
            },
        );
        self.write_data_and_snapshot(&data, project)?;
        let e = data.projects.get(project).cloned().unwrap_or_default();
        Ok(View { project: project.to_string(), rules: e.rules, pending: e.pending })
    }

    pub fn reject(&self, project: &str, id: &str) -> Result<View, String> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut data = self.read_data()?;
        let entry = data.projects.entry(project.to_string()).or_default();
        let before = entry.pending.len();
        entry.pending.retain(|p| p.id != id);
        if entry.pending.len() == before {
            return Err(tr!("Nie znaleziono propozycji.", "Proposal not found.").into());
        }
        self.write_data_and_snapshot(&data, project)?;
        let e = data.projects.get(project).cloned().unwrap_or_default();
        Ok(View { project: project.to_string(), rules: e.rules, pending: e.pending })
    }

    /// Agent proposal — never activates a rule directly; only appends to `pending` for owner approval.
    pub fn propose_as(
        &self,
        session: &str,
        project: &str,
        name: &str,
        kind: RuleKind,
        patterns: &[String],
        exceptions: &[String],
        reason: &str,
        agent: &str,
    ) -> Result<(), String> {
        let name = name.trim().to_string();
        if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
            return Err(tr!("Podaj krótką nazwę zakazu (1–160 znaków).", "Provide a short rule name (1–160 chars).").into());
        }
        let (patterns, exceptions) = validate_patterns(kind, patterns, exceptions)?;
        {
            let mut proposed = self.proposed.lock().unwrap_or_else(|e| e.into_inner());
            proposed.retain(|_, times| {
                times.retain(|at| at.elapsed() < PROPOSE_EVERY);
                !times.is_empty()
            });
            if proposed.get(session).is_some_and(|t| t.len() >= PROPOSE_MOST) {
                return Err(tr!("Za dużo propozycji naraz. Zaczekaj na decyzję właściciela.", "Too many proposals at once. Wait for the owner's decision.").into());
            }
            proposed.entry(session.into()).or_default().push(Instant::now());
        }
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut data = self.read_data()?;
        let entry = data.projects.entry(project.to_string()).or_default();
        if entry.pending.len() >= MAX_PENDING {
            return Err(tr!("Kolejka propozycji jest pełna.", "Proposal queue is full.").into());
        }
        entry.pending.push(Proposal {
            id: new_id(),
            name,
            kind,
            patterns,
            exceptions,
            reason: reason.trim().chars().take(240).collect(),
            by: agent.into(),
            source: session.into(),
            created_at_ms: now_ms(),
        });
        let body = serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?;
        write_atomic(&self.path, &body).map_err(|e| e.to_string())
    }
}

pub struct AppProjectRules(pub Arc<Store>);

pub fn setup(app: &AppHandle, support: &Path) {
    let runtime = crate::env::runtime_dir(support);
    app.manage(AppProjectRules(Arc::new(Store::new(support, &runtime))));
}

fn resolve_key(folder: &str) -> Result<String, String> {
    project_key(Path::new(folder)).ok_or_else(|| tr!("Nieznany folder projektu.", "Unknown project folder.").into())
}

fn emit_changed(app: &AppHandle, project: &str) {
    let _ = app.emit(EVENT, json!({ "project": project }));
}

#[tauri::command]
pub fn project_rules_view(store: State<'_, AppProjectRules>, folder: String) -> Result<View, String> {
    let key = resolve_key(&folder)?;
    store.0.view(&key)
}

#[tauri::command]
pub fn project_rules_save(app: AppHandle, store: State<'_, AppProjectRules>, folder: String, draft: RuleDraft) -> Result<View, String> {
    let key = resolve_key(&folder)?;
    let view = store.0.save(&key, draft)?;
    emit_changed(&app, &key);
    Ok(view)
}

#[tauri::command]
pub fn project_rules_toggle(app: AppHandle, store: State<'_, AppProjectRules>, folder: String, id: String, enabled: bool) -> Result<View, String> {
    let key = resolve_key(&folder)?;
    let view = store.0.toggle(&key, &id, enabled)?;
    emit_changed(&app, &key);
    Ok(view)
}

#[tauri::command]
pub fn project_rules_remove(app: AppHandle, store: State<'_, AppProjectRules>, folder: String, id: String) -> Result<View, String> {
    let key = resolve_key(&folder)?;
    let view = store.0.remove(&key, &id)?;
    emit_changed(&app, &key);
    Ok(view)
}

#[tauri::command]
pub fn project_rules_approve(app: AppHandle, store: State<'_, AppProjectRules>, folder: String, id: String) -> Result<View, String> {
    let key = resolve_key(&folder)?;
    let view = store.0.approve(&key, &id)?;
    emit_changed(&app, &key);
    Ok(view)
}

#[tauri::command]
pub fn project_rules_reject(app: AppHandle, store: State<'_, AppProjectRules>, folder: String, id: String) -> Result<View, String> {
    let key = resolve_key(&folder)?;
    let view = store.0.reject(&key, &id)?;
    emit_changed(&app, &key);
    Ok(view)
}

/// MCP tool definition for `propose_project_rule`.
pub fn definition() -> Value {
    json!({
        "name": TOOL,
        "description": "Propose a new project-wide prohibition rule (file path glob or shell command) for the owner to approve. Agents cannot activate or weaken rules directly.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": { "type": "string", "description": "Short human-readable rule name (e.g. 'Migracji nikt nie rusza')." },
                "kind": { "type": "string", "enum": ["file", "command"], "description": "'file' for path globs, 'command' for shell commands." },
                "patterns": { "type": "array", "items": { "type": "string" }, "description": "Patterns to block (e.g. ['migrations/**'] or ['git push --force'])." },
                "exceptions": { "type": "array", "items": { "type": "string" }, "description": "Optional exception globs for file rules (e.g. ['!migrations/README.md'])." },
                "reason": { "type": "string", "description": "Why this rule should be added." }
            },
            "required": ["name", "kind", "patterns"]
        }
    })
}

pub fn tool(app: &AppHandle, who: &crate::artifacts::tools::Caller, args: &Value) -> Result<Value, String> {
    let store = app.try_state::<AppProjectRules>().ok_or("Project rules store not initialized")?;
    let key = project_key(&who.folder)
        .ok_or_else(|| tr!("Ta rozmowa nie ma projektu, więc nie ma własnych zakazów.", "This conversation has no project, so it has no project rules.").to_string())?;
    let name = args["name"].as_str().unwrap_or_default();
    let kind = match args["kind"].as_str() {
        Some("command") => RuleKind::Command,
        Some("file") => RuleKind::File,
        _ => return Err("kind must be 'file' or 'command'".into()),
    };
    let to_vec = |v: &Value| -> Vec<String> {
        v.as_array()
            .into_iter()
            .flatten()
            .filter_map(|x| x.as_str().map(String::from))
            .collect()
    };
    let patterns = to_vec(&args["patterns"]);
    let exceptions = to_vec(&args["exceptions"]);
    let reason = args["reason"].as_str().unwrap_or_default();
    store.0.propose_as(&who.session, &key, name, kind, &patterns, &exceptions, reason, &who.agent)?;
    emit_changed(app, &key);
    Ok(json!({ "proposed": true, "saved": false, "note": "The owner decides. Agents cannot activate or weaken rules." }))
}

/// Violation detected after a turn completes (for all agents, including Codex and Antigravity).
/// Desk NEVER reverts files automatically.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostTurnViolation {
    pub rule_id: String,
    pub rule_name: String,
    pub files: Vec<String>,
    pub shared_folder: bool,
}

/// Lightweight snapshot of working-tree status before a turn starts (`git status --porcelain`).
pub fn snapshot_workspace(cwd: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let Ok(output) = std::process::Command::new("git")
        .args(["status", "--porcelain", "-uall"])
        .current_dir(cwd)
        .output()
    else {
        return out;
    };
    if !output.status.success() {
        return out;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines() {
        if line.len() < 4 {
            continue;
        }
        let status = line[..2].to_string();
        let raw_path = line[3..].trim();
        let path = raw_path.rsplit(" -> ").next().unwrap_or(raw_path).trim_matches('"');
        if !path.is_empty() {
            out.insert(path.replace('\\', "/"), status);
        }
    }
    out
}

/// Compares workspace state after a turn against `before` and returns any violated file rules.
pub fn check_post_turn(
    runtime: &Path,
    root: &Path,
    cwd: &Path,
    before: &BTreeMap<String, String>,
    shared_folder: bool,
) -> Vec<PostTurnViolation> {
    let rules = load_snapshot(runtime, root);
    if rules.is_empty() {
        return Vec::new();
    }
    let after = snapshot_workspace(cwd);
    let changed: Vec<String> = after
        .iter()
        .filter(|(path, status)| before.get(*path) != Some(*status))
        .map(|(path, _)| path.clone())
        .collect();
    if changed.is_empty() {
        return Vec::new();
    }
    let mut violations = Vec::new();
    for rule in &rules {
        if rule.kind != RuleKind::File {
            continue;
        }
        let files: Vec<String> = changed.iter().filter(|f| rule.matches_file(f)).cloned().collect();
        if !files.is_empty() {
            violations.push(PostTurnViolation {
                rule_id: rule.id.clone(),
                rule_name: rule.name.clone(),
                files,
                shared_folder,
            });
        }
    }
    violations
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dirs() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let support = dir.path().join("support");
        let runtime = dir.path().join("runtime");
        std::fs::create_dir_all(&support).unwrap();
        std::fs::create_dir_all(&runtime).unwrap();
        (dir, support, runtime)
    }

    #[test]
    fn glob_matches_files_and_exceptions() {
        let rule = ProjectRule {
            id: "r1".into(),
            name: "Migracji nikt nie rusza".into(),
            kind: RuleKind::File,
            patterns: vec!["migrations/**".into(), "db/schema.sql".into()],
            exceptions: vec!["!migrations/README.md".into()],
            enabled: true,
            by: OWNER.into(),
            created_at_ms: 0,
            hits: 0,
        };
        assert!(rule.matches_file("migrations/0014_users.sql"));
        assert!(rule.matches_file("migrations/sub/0015.sql"));
        assert!(rule.matches_file("db/schema.sql"));
        assert!(!rule.matches_file("migrations/README.md"));
        assert!(!rule.matches_file("src/main.rs"));
        // Path traversal & absolute paths are rejected
        assert!(!rule.matches_file("../migrations/0014.sql"));
        assert!(!rule.matches_file("/migrations/0014.sql"));
    }

    #[test]
    fn command_matching_checks_program_subcommand_and_flags() {
        let rule = ProjectRule {
            id: "r2".into(),
            name: "Nikt nie robi force push".into(),
            kind: RuleKind::Command,
            patterns: vec!["git push --force".into(), "git push -f".into()],
            exceptions: vec![],
            enabled: true,
            by: OWNER.into(),
            created_at_ms: 0,
            hits: 0,
        };
        let args = |xs: &[&str]| xs.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(rule.matches_command("git", &args(&["push", "origin", "main", "--force"])));
        assert!(rule.matches_command("/usr/bin/git", &args(&["push", "-f", "origin"])));
        assert!(!rule.matches_command("git", &args(&["push", "origin", "main"])));
        assert!(!rule.matches_command("echo", &args(&["git", "push", "--force"])));
    }

    #[test]
    fn store_saves_reads_and_writes_atomic_snapshot() {
        let (_dir, support, runtime) = temp_dirs();
        let store = Store::new(&support, &runtime);
        let project = support.join("my-repo");
        std::fs::create_dir_all(&project).unwrap();
        let key = project_key(&project).unwrap();

        let view = store
            .save(
                &key,
                RuleDraft {
                    id: None,
                    name: "Migracji nikt nie rusza".into(),
                    kind: RuleKind::File,
                    patterns: vec!["migrations/**".into()],
                    exceptions: vec!["!migrations/README.md".into()],
                },
            )
            .unwrap();
        assert_eq!(view.rules.len(), 1);

        let snap = load_snapshot(&runtime, &project);
        assert_eq!(snap.len(), 1);
        assert_eq!(snap[0].name, "Migracji nikt nie rusza");

        // Toggling off removes it from active snapshot
        store.toggle(&key, &view.rules[0].id, false).unwrap();
        assert!(load_snapshot(&runtime, &project).is_empty());
    }

    #[test]
    fn damaged_store_file_is_never_overwritten() {
        let (_dir, support, runtime) = temp_dirs();
        let path = support.join("project-rules.json");
        std::fs::write(&path, "{not valid json").unwrap();
        let store = Store::new(&support, &runtime);
        let err = store
            .save(
                "/tmp/proj",
                RuleDraft {
                    id: None,
                    name: "Test".into(),
                    kind: RuleKind::File,
                    patterns: vec!["a/**".into()],
                    exceptions: vec![],
                },
            )
            .unwrap_err();
        assert!(err.contains("damaged"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{not valid json");
    }

    #[test]
    fn agent_proposal_goes_to_pending_not_active_rules() {
        let (_dir, support, runtime) = temp_dirs();
        let store = Store::new(&support, &runtime);
        let key = "/tmp/proj-prop";
        store
            .propose_as("s1", key, "Chroń .env", RuleKind::File, &[".env*".into()], &[], "Sekrety", "claude")
            .unwrap();
        let view = store.view(key).unwrap();
        assert!(view.rules.is_empty());
        assert_eq!(view.pending.len(), 1);
        let approved = store.approve(key, &view.pending[0].id).unwrap();
        assert_eq!(approved.rules.len(), 1);
        assert!(approved.pending.is_empty());
    }

    #[test]
    fn post_turn_detects_protected_file_change_without_reverting() {
        let (_dir, support, runtime) = temp_dirs();
        let repo = support.join("git-proj");
        std::fs::create_dir_all(repo.join("migrations")).unwrap();
        let git = |args: &[&str]| {
            let status = std::process::Command::new("git").args(args).current_dir(&repo).status().unwrap();
            assert!(status.success(), "git {args:?} failed");
        };
        git(&["init"]);
        git(&["config", "user.email", "test@example.com"]);
        git(&["config", "user.name", "Test"]);
        std::fs::write(repo.join("migrations/001.sql"), "SELECT 1;").unwrap();
        std::fs::write(repo.join("migrations/README.md"), "docs").unwrap();
        git(&["add", "."]);
        git(&["commit", "-m", "init"]);

        let store = Store::new(&support, &runtime);
        let key = project_key(&repo).unwrap();
        store
            .save(
                &key,
                RuleDraft {
                    id: None,
                    name: "Migracji nikt nie rusza".into(),
                    kind: RuleKind::File,
                    patterns: vec!["migrations/**".into()],
                    exceptions: vec!["!migrations/README.md".into()],
                },
            )
            .unwrap();

        let before = snapshot_workspace(&repo);
        std::fs::write(repo.join("migrations/001.sql"), "SELECT 2;").unwrap();
        std::fs::write(repo.join("migrations/README.md"), "updated docs").unwrap();

        let violations = check_post_turn(&runtime, &repo, &repo, &before, false);
        assert_eq!(violations.len(), 1);
        assert_eq!(violations[0].rule_name, "Migracji nikt nie rusza");
        assert_eq!(violations[0].files, vec!["migrations/001.sql".to_string()]);
        // Must NEVER revert automatically
        assert_eq!(std::fs::read_to_string(repo.join("migrations/001.sql")).unwrap(), "SELECT 2;");
    }
}
