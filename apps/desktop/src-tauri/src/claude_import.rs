//! Automatic discovery and import of Claude Code's MCP servers and Skills
//! so Desk 2.0 can expose them through its Universal Skill & MCP Hub to all
//! other agents (Codex, Grok, Gemini, opencode, company LLM).
//!
//! Never returns raw secret values from `env` blocks — only key names (`envKeys`).

use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum McpTransport {
    Stdio,
    Http,
    Sse,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredMcpServer {
    pub id: String,
    pub name: String,
    pub transport: McpTransport,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub url: Option<String>,
    pub env_keys: Vec<String>,
    pub source: String,
    pub scope: String,
    pub project_path: Option<String>,
    pub enabled: bool,
    pub synced_agents: Vec<String>,
    pub approval_policy: String,
    pub use_wire_guard: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSkill {
    pub id: String,
    pub name: String,
    pub description: String,
    pub path: String,
    pub source: String,
    pub project_path: Option<String>,
    pub has_scripts: bool,
    pub synced_agents: Vec<String>,
    pub inject_mode: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeImportSummary {
    pub mcp_servers: Vec<DiscoveredMcpServer>,
    pub skills: Vec<DiscoveredSkill>,
    pub claude_config_found: bool,
    pub scanned_at_ms: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn default_synced_agents() -> Vec<String> {
    vec!["claude".into(), "codex".into(), "grok".into(), "gemini".into()]
}

/// Discover all Claude MCP servers and Skills for `home` and known `project_paths`.
pub fn discover_all(home: &Path, project_paths: &[String]) -> ClaudeImportSummary {
    let mut mcp_servers = Vec::new();
    let mut seen_mcp = HashSet::new();
    let mut claude_config_found = false;

    // 1. ~/.claude.json (top-level mcpServers + per-project mcpServers)
    let claude_json = home.join(".claude.json");
    if let Ok(text) = std::fs::read_to_string(&claude_json) {
        claude_config_found = true;
        if let Ok(root) = serde_json::from_str::<Value>(&text) {
            extract_mcp_map(
                root.get("mcpServers"),
                "~/.claude.json",
                "global",
                None,
                &mut mcp_servers,
                &mut seen_mcp,
            );
            if let Some(projects) = root.get("projects").and_then(|v| v.as_object()) {
                for (proj_path, cfg) in projects {
                    extract_mcp_map(
                        cfg.get("mcpServers"),
                        "~/.claude.json (project)",
                        "project",
                        Some(proj_path.clone()),
                        &mut mcp_servers,
                        &mut seen_mcp,
                    );
                }
            }
        }
    }

    // 2. ~/.claude/settings.json (optional mcpServers)
    let settings_json = home.join(".claude").join("settings.json");
    if let Ok(text) = std::fs::read_to_string(&settings_json) {
        claude_config_found = true;
        if let Ok(root) = serde_json::from_str::<Value>(&text) {
            extract_mcp_map(
                root.get("mcpServers"),
                "~/.claude/settings.json",
                "global",
                None,
                &mut mcp_servers,
                &mut seen_mcp,
            );
        }
    }

    // 3. Project-level `.mcp.json`
    for proj in project_paths {
        let p = Path::new(proj).join(".mcp.json");
        if let Ok(text) = std::fs::read_to_string(&p)
            && let Ok(root) = serde_json::from_str::<Value>(&text)
        {
            extract_mcp_map(
                root.get("mcpServers"),
                ".mcp.json",
                "project",
                Some(proj.clone()),
                &mut mcp_servers,
                &mut seen_mcp,
            );
        }
    }

    // 4. Skills from ~/.claude/skills, ~/.agents/skills, and <project>/.claude/skills
    let mut skills = Vec::new();
    let mut seen_skills = HashSet::new();

    scan_skills_dir(
        &home.join(".claude").join("skills"),
        "claude-global",
        None,
        &mut skills,
        &mut seen_skills,
    );
    scan_skills_dir(
        &home.join(".agents").join("skills"),
        "agents-global",
        None,
        &mut skills,
        &mut seen_skills,
    );
    scan_plugin_skills(&home.join(".claude").join("plugins"), &mut skills, &mut seen_skills);
    for proj in project_paths {
        scan_skills_dir(
            &Path::new(proj).join(".claude").join("skills"),
            "claude-project",
            Some(proj.clone()),
            &mut skills,
            &mut seen_skills,
        );
    }

    mcp_servers.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    skills.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    ClaudeImportSummary {
        mcp_servers,
        skills,
        claude_config_found,
        scanned_at_ms: now_ms(),
    }
}

fn extract_mcp_map(
    map_val: Option<&Value>,
    source: &str,
    scope: &str,
    project_path: Option<String>,
    out: &mut Vec<DiscoveredMcpServer>,
    seen: &mut HashSet<String>,
) {
    let Some(obj) = map_val.and_then(|v| v.as_object()) else {
        return;
    };
    for (name, spec) in obj {
        let dedup_key = format!(
            "{}::{}",
            name,
            project_path.as_deref().unwrap_or("global")
        );
        if !seen.insert(dedup_key.clone()) {
            continue;
        }
        if spec.is_object() {
            out.push(McpSpec {
                name: name.clone(),
                config: spec.clone(),
                source: source.to_string(),
                scope: if scope == "project" { McpScope::Project } else { McpScope::Global },
                project_path: project_path.clone(),
            }.discovered());
        }
    }
}

pub(crate) fn scan_skills_dir(
    dir: &Path,
    source: &str,
    project_path: Option<String>,
    out: &mut Vec<DiscoveredSkill>,
    seen: &mut HashSet<String>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let skill_md = path.join("SKILL.md");
        if !skill_md.is_file() {
            continue;
        }
        let canon = skill_md
            .canonicalize()
            .unwrap_or_else(|_| skill_md.clone())
            .to_string_lossy()
            .to_string();
        if !seen.insert(canon.clone()) {
            continue;
        }
        let folder_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("skill")
            .to_string();
        let content = std::fs::read_to_string(&skill_md).unwrap_or_default();
        let (fm_name, fm_desc) = parse_skill_frontmatter(&content);
        let name = fm_name.unwrap_or(folder_name);
        let description = fm_desc.unwrap_or_else(|| first_non_empty_line(&content));
        let has_scripts = has_scripts_dir(&path);

        out.push(DiscoveredSkill {
            id: if project_path.is_some() || source.starts_with("grok-") {
                format!("{source}::{}", skill_md.display())
            } else {
                format!("{source}::{name}")
            },
            name,
            description,
            path: skill_md.to_string_lossy().to_string(),
            source: source.to_string(),
            project_path: project_path.clone(),
            has_scripts,
            synced_agents: default_synced_agents(),
            inject_mode: "auto-inject".into(),
        });
    }
}

/// Skills shipped by Claude plugins: every `skills/` folder under
/// `~/.claude/plugins` (a bounded walk; plugin caches nest a few levels).
fn scan_plugin_skills(root: &Path, out: &mut Vec<DiscoveredSkill>, seen: &mut HashSet<String>) {
    fn walk(dir: &Path, depth: usize, found: &mut Vec<PathBuf>) {
        if depth == 0 {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for e in entries.flatten() {
            let p = e.path();
            // A symlink could loop back up the tree.
            if !e.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            if p.file_name().is_some_and(|n| n == "skills") {
                found.push(p);
            } else {
                walk(&p, depth - 1, found);
            }
        }
    }
    let mut dirs = Vec::new();
    walk(root, 7, &mut dirs);
    dirs.sort();
    for d in dirs {
        scan_skills_dir(&d, "claude-plugin", None, out, seen);
    }
}

/// Scope of a discovered MCP server configuration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpScope {
    Global,
    Project,
}

/// One MCP server as Claude has it, secrets included. Never log or serialize
/// to the frontend: `mcp_sync` turns it into per-agent configs that carry
/// references (`${NAME}`) instead of values.
#[derive(Debug, Clone, PartialEq)]
pub struct McpSpec {
    pub name: String,
    pub config: Value,
    pub source: String,
    pub scope: McpScope,
    pub project_path: Option<String>,
}

impl McpSpec {
    /// Stable identifier matching the public row, including the native source
    /// when a server of the same name can also be defined by Claude.
    pub fn id(&self) -> String {
        let scope = self.project_path.as_deref().unwrap_or("global");
        if self.source == "grok" {
            format!("grok::{scope}::{}", self.name)
        } else {
            format!("{}::{scope}", self.name)
        }
    }

    pub(crate) fn discovered(&self) -> DiscoveredMcpServer {
        let config = &self.config;
        let url = config
            .get("url")
            .and_then(|v| v.as_str())
            .map(|u| sanitize_url_str(u).0);
        let command = config
            .get("command")
            .and_then(|v| v.as_str())
            .map(|c| sanitize_command_str(c).0);
        let raw_args: Vec<String> = config
            .get("args")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let args = sanitize_args_list(&raw_args).0;
        let explicit_type = config.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let transport = match explicit_type.to_ascii_lowercase().as_str() {
            "sse" => McpTransport::Sse,
            "http" | "streamable-http" | "streamablehttp" => McpTransport::Http,
            _ if url.is_some() => McpTransport::Http,
            _ => McpTransport::Stdio,
        };
        let mut env_keys: Vec<String> = config
            .get("env")
            .and_then(|v| v.as_object())
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        env_keys.sort();

        DiscoveredMcpServer {
            id: self.id(),
            name: self.name.clone(),
            transport,
            command,
            args,
            url,
            env_keys,
            source: self.source.clone(),
            scope: if self.is_global() { "global" } else { "project" }.into(),
            project_path: self.project_path.clone(),
            enabled: true,
            synced_agents: default_synced_agents(),
            approval_policy: "ask".into(),
            use_wire_guard: false,
        }
    }

    pub fn is_global(&self) -> bool {
        self.scope == McpScope::Global && self.project_path.is_none()
    }
}

/// READ ONLY: global servers of `~/.claude.json` and `~/.claude/settings.json`,
/// per-project entries from `~/.claude.json`, and each project's `.mcp.json`,
/// preserving source and project scope. Deduplicates only within the same scope
/// (`name` + `project_path`), never across different projects.
pub fn read_mcp_specs(home: &Path, project_paths: &[String]) -> Vec<McpSpec> {
    let mut out: Vec<McpSpec> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut take = |map_val: Option<&Value>,
                    source: &str,
                    scope: McpScope,
                    project_path: Option<String>| {
        let Some(obj) = map_val.and_then(Value::as_object) else {
            return;
        };
        for (name, cfg) in obj {
            if !cfg.is_object() {
                continue;
            }
            let key = format!(
                "{}::{}",
                name,
                project_path.as_deref().unwrap_or("global")
            );
            if seen.insert(key) {
                out.push(McpSpec {
                    name: name.clone(),
                    config: cfg.clone(),
                    source: source.to_string(),
                    scope,
                    project_path: project_path.clone(),
                });
            }
        }
    };
    let read = |p: PathBuf| -> Option<Value> {
        serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()
    };
    let claude_json = read(home.join(".claude.json"));
    if let Some(root) = claude_json.as_ref() {
        take(root.get("mcpServers"), "~/.claude.json", McpScope::Global, None);
        if let Some(projects) = root.get("projects").and_then(Value::as_object) {
            for (proj_path, cfg) in projects {
                take(
                    cfg.get("mcpServers"),
                    "~/.claude.json (project)",
                    McpScope::Project,
                    Some(proj_path.clone()),
                );
            }
        }
    }
    let settings_json = read(home.join(".claude").join("settings.json"));
    if let Some(root) = settings_json.as_ref() {
        take(
            root.get("mcpServers"),
            "~/.claude/settings.json",
            McpScope::Global,
            None,
        );
    }
    for proj in project_paths {
        if let Some(root) = read(Path::new(proj).join(".mcp.json")) {
            take(
                root.get("mcpServers"),
                ".mcp.json",
                McpScope::Project,
                Some(proj.clone()),
            );
        }
    }
    out
}

const REDACTED: &str = "REDACTED";

fn is_env_var_name(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// True only for pure environment-variable references without literal defaults
/// (`${NAME}`, `$NAME`, `{env:NAME}`).
fn is_env_ref(val: &str) -> bool {
    let s = val.trim();
    if let Some(inner) = s.strip_prefix("${").and_then(|r| r.strip_suffix('}')) {
        return is_env_var_name(inner);
    }
    if let Some(inner) = s.strip_prefix("{env:").and_then(|r| r.strip_suffix('}')) {
        return is_env_var_name(inner);
    }
    if let Some(inner) = s.strip_prefix('$') {
        return is_env_var_name(inner);
    }
    false
}

fn is_bearer_env_ref(val: &str) -> bool {
    let s = val.trim();
    if is_env_ref(s) {
        return true;
    }
    let lower = s.to_ascii_lowercase();
    for prefix in ["bearer ", "basic "] {
        if lower.starts_with(prefix) {
            return is_env_ref(s[prefix.len()..].trim());
        }
    }
    false
}

fn is_sensitive_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    let tokens: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.is_empty() {
        return false;
    }
    if tokens.len() == 1 && tokens[0] == "key" {
        return true;
    }
    for (idx, tok) in tokens.iter().enumerate() {
        if matches!(
            *tok,
            "token"
                | "secret"
                | "password"
                | "passwd"
                | "pwd"
                | "pass"
                | "passphrase"
                | "auth"
                | "authorization"
                | "apikey"
                | "credential"
                | "credentials"
                | "bearer"
                | "jwt"
                | "pat"
                | "sig"
                | "signature"
                | "cookie"
                | "sas"
                | "session"
                | "accesstoken"
                | "refreshtoken"
                | "authtoken"
                | "clientsecret"
                | "idtoken"
                | "privatekey"
        ) {
            return true;
        }
        if *tok == "key"
            && idx > 0
            && matches!(
                tokens[idx - 1],
                "api"
                    | "auth"
                    | "access"
                    | "secret"
                    | "private"
                    | "client"
                    | "signing"
                    | "x"
                    | "session"
                    | "token"
                    | "master"
                    | "encryption"
                    | "subscription"
                    | "app"
                    | "service"
                    | "webhook"
            )
        {
            return true;
        }
    }
    false
}

fn looks_like_jwt(s: &str) -> bool {
    if !s.starts_with("eyJ") || s.len() < 20 {
        return false;
    }
    let mut parts = s.split('.');
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(a), Some(b), Some(c), None) => {
            !a.is_empty()
                && !b.is_empty()
                && !c.is_empty()
                && s.bytes()
                    .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_' | b'.'))
        }
        _ => false,
    }
}

fn looks_like_secret_value(val: &str) -> bool {
    let s = val.trim();
    if s.is_empty() || is_bearer_env_ref(s) {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    for prefix in ["bearer ", "basic "] {
        if lower.starts_with(prefix) && !s[prefix.len()..].trim().is_empty() {
            return true;
        }
    }
    const SECRET_PREFIXES: &[&str] = &[
        "sk-",
        "sk_live_",
        "sk_test_",
        "rk_live_",
        "rk_test_",
        "pk_live_",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "github_pat_",
        "glpat-",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "xoxr-",
        "xoxs-",
        "AIza",
        "AKIA",
        "ASIA",
        "hf_",
        "npm_",
        "pypi-",
        "SG.",
        "dop_v1_",
        "ya29.",
    ];
    for prefix in SECRET_PREFIXES {
        if s.starts_with(prefix) && s.len() >= prefix.len() + 6 {
            return true;
        }
    }
    looks_like_jwt(s)
}

fn sanitize_kv_string(raw: &str) -> (String, bool) {
    let mut changed = false;
    let parts: Vec<String> = raw
        .split('&')
        .map(|part| {
            let Some((raw_k, raw_v)) = part.split_once('=') else {
                if looks_like_secret_value(part) {
                    changed = true;
                    return REDACTED.to_string();
                }
                return part.to_string();
            };
            let k = percent_encoding::percent_decode_str(raw_k).decode_utf8_lossy();
            let v = percent_encoding::percent_decode_str(raw_v).decode_utf8_lossy();
            if (is_sensitive_key(&k) && !v.is_empty() && !is_env_ref(&v))
                || looks_like_secret_value(&v)
            {
                changed = true;
                format!("{raw_k}={REDACTED}")
            } else {
                part.to_string()
            }
        })
        .collect();
    (parts.join("&"), changed)
}

fn sanitize_url_fallback(raw: &str) -> (String, bool) {
    let mut has_literal_secret = false;
    let mut changed = false;
    let (before_frag, frag) = match raw.split_once('#') {
        Some((b, f)) => (b, Some(f)),
        None => (raw, None),
    };
    let (before_q, query) = match before_frag.split_once('?') {
        Some((b, q)) => (b, Some(q)),
        None => (before_frag, None),
    };
    let mut out = if let Some((scheme, rest)) = before_q.split_once("://") {
        let (authority, path) = match rest.find('/') {
            Some(idx) => (&rest[..idx], &rest[idx..]),
            None => (rest, ""),
        };
        let clean_auth = if let Some((userinfo, host)) = authority.rsplit_once('@') {
            changed = true;
            let parts_ok = !userinfo.is_empty()
                && userinfo
                    .split(':')
                    .all(|p| p.is_empty() || is_env_ref(p));
            if !parts_ok {
                has_literal_secret = true;
            }
            host
        } else {
            authority
        };
        let segs: Vec<&str> = path.split('/').collect();
        let mut path_changed = false;
        let clean_segs: Vec<&str> = segs
            .into_iter()
            .map(|seg| {
                if looks_like_secret_value(seg) {
                    path_changed = true;
                    has_literal_secret = true;
                    REDACTED
                } else {
                    seg
                }
            })
            .collect();
        if path_changed {
            changed = true;
            format!("{scheme}://{clean_auth}{}", clean_segs.join("/"))
        } else {
            format!("{scheme}://{clean_auth}{path}")
        }
    } else {
        before_q.to_string()
    };
    if let Some(q) = query {
        let (clean_q, q_secret) = sanitize_kv_string(q);
        if q_secret {
            changed = true;
            has_literal_secret = true;
        }
        out.push('?');
        out.push_str(&clean_q);
    }
    if let Some(f) = frag {
        let clean_f = if f.contains('=') {
            let (cf, f_secret) = sanitize_kv_string(f);
            if f_secret {
                changed = true;
                has_literal_secret = true;
            }
            cf
        } else if looks_like_secret_value(f) {
            changed = true;
            has_literal_secret = true;
            REDACTED.to_string()
        } else {
            f.to_string()
        };
        out.push('#');
        out.push_str(&clean_f);
    }
    if changed {
        (out, has_literal_secret)
    } else {
        (raw.to_string(), false)
    }
}

/// Remove credentials from a URL for display, and report whether the URL
/// carried literal (non-env-reference) credentials.
fn sanitize_url_str(raw: &str) -> (String, bool) {
    let Ok(mut u) = url::Url::parse(raw) else {
        return sanitize_url_fallback(raw);
    };
    let mut changed = false;
    let mut has_literal_secret = false;

    let has_user = !u.username().is_empty();
    let has_pass = u.password().is_some();
    if has_user || has_pass {
        let user_dec = percent_encoding::percent_decode_str(u.username()).decode_utf8_lossy();
        let pass_dec = u
            .password()
            .map(|p| percent_encoding::percent_decode_str(p).decode_utf8_lossy());
        let user_is_literal = has_user && !is_env_ref(&user_dec);
        let pass_is_literal = pass_dec
            .as_deref()
            .is_some_and(|p| !p.is_empty() && !is_env_ref(p));
        if user_is_literal || pass_is_literal {
            has_literal_secret = true;
        }
        if u.set_username("").is_err() || u.set_password(None).is_err() {
            return sanitize_url_fallback(raw);
        }
        changed = true;
    }

    let path = u.path().to_string();
    let mut path_changed = false;
    let clean_path: String = path
        .split('/')
        .map(|seg| {
            if looks_like_secret_value(seg) {
                path_changed = true;
                has_literal_secret = true;
                REDACTED
            } else {
                seg
            }
        })
        .collect::<Vec<_>>()
        .join("/");
    if path_changed {
        u.set_path(&clean_path);
        changed = true;
    }

    if let Some(q) = u.query() {
        let (clean_q, q_secret) = sanitize_kv_string(q);
        if q_secret {
            u.set_query(Some(&clean_q));
            changed = true;
            has_literal_secret = true;
        }
    }

    if let Some(f) = u.fragment() {
        if f.contains('=') {
            let (clean_f, f_secret) = sanitize_kv_string(f);
            if f_secret {
                u.set_fragment(Some(&clean_f));
                changed = true;
                has_literal_secret = true;
            }
        } else if looks_like_secret_value(f) {
            u.set_fragment(Some(REDACTED));
            changed = true;
            has_literal_secret = true;
        }
    }

    if changed {
        (u.to_string(), has_literal_secret)
    } else {
        (raw.to_string(), false)
    }
}

fn sanitize_header_value(raw: &str) -> (String, bool) {
    if let Some((name, val)) = raw.split_once(':') {
        let trimmed_name = name.trim();
        let trimmed_val = val.trim();
        if (is_sensitive_key(trimmed_name) && !trimmed_val.is_empty() && !is_bearer_env_ref(trimmed_val))
            || looks_like_secret_value(trimmed_val)
        {
            return (format!("{trimmed_name}: {REDACTED}"), true);
        }
        return (raw.to_string(), false);
    }
    if looks_like_secret_value(raw) {
        (REDACTED.to_string(), true)
    } else {
        (raw.to_string(), false)
    }
}

fn is_env_assignment_key(key: &str) -> bool {
    let mut chars = key.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn is_tls_key_file(flag_name: &str, val: &str) -> bool {
    if flag_name != "key" || looks_like_secret_value(val) {
        return false;
    }
    let has_sep = val.contains('/') || val.contains('\\');
    let lower = val.to_ascii_lowercase();
    has_sep && (lower.ends_with(".pem") || lower.ends_with(".key") || lower.ends_with(".crt"))
}

fn sanitize_args_list(args: &[String]) -> (Vec<String>, bool) {
    let mut out = Vec::with_capacity(args.len());
    let mut has_literal_secret = false;
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        // --header <val> / -H <val> / --headers <val>
        if matches!(arg.as_str(), "--header" | "-H" | "--headers") {
            out.push(arg.clone());
            if let Some(next) = args.get(i + 1) {
                let (clean, secret) = sanitize_header_value(next);
                if secret {
                    has_literal_secret = true;
                }
                out.push(clean);
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        // --header=<val> / -H=<val> / --headers=<val>
        if let Some(rest) = arg
            .strip_prefix("--header=")
            .or_else(|| arg.strip_prefix("-H="))
            .or_else(|| arg.strip_prefix("--headers="))
        {
            let prefix_len = arg.len() - rest.len();
            let (clean, secret) = sanitize_header_value(rest);
            if secret {
                has_literal_secret = true;
            }
            out.push(format!("{}{}", &arg[..prefix_len], clean));
            i += 1;
            continue;
        }
        // --flag=value or -flag=value
        if arg.starts_with('-') {
            if let Some((flag, val)) = arg.split_once('=') {
                let flag_name = flag.trim_start_matches('-');
                if is_sensitive_key(flag_name)
                    && !val.is_empty()
                    && !is_bearer_env_ref(val)
                    && !is_tls_key_file(flag_name, val)
                {
                    has_literal_secret = true;
                    out.push(format!("{flag}={REDACTED}"));
                } else if val.contains("://") {
                    let (clean, secret) = sanitize_url_str(val);
                    if secret {
                        has_literal_secret = true;
                    }
                    out.push(format!("{flag}={clean}"));
                } else if looks_like_secret_value(val) {
                    has_literal_secret = true;
                    out.push(format!("{flag}={REDACTED}"));
                } else {
                    out.push(arg.clone());
                }
                i += 1;
                continue;
            }
            // --sensitive-flag <value> (only long flags or length > 2 so `-p 8080` is safe)
            let flag_name = arg.trim_start_matches('-');
            if (arg.starts_with("--") || flag_name.len() > 2) && is_sensitive_key(flag_name) {
                out.push(arg.clone());
                if let Some(next) = args.get(i + 1)
                    && !next.starts_with("--")
                {
                    if !next.is_empty()
                        && !is_bearer_env_ref(next)
                        && !is_tls_key_file(flag_name, next)
                    {
                        has_literal_secret = true;
                        out.push(REDACTED.to_string());
                    } else {
                        out.push(next.clone());
                    }
                    i += 2;
                    continue;
                }
                i += 1;
                continue;
            }
        }
        // KEY=value (for example passed via `env` or `docker -e`)
        if !arg.starts_with('-')
            && let Some((key, val)) = arg.split_once('=')
            && is_env_assignment_key(key)
        {
            if is_sensitive_key(key) && !val.is_empty() && !is_bearer_env_ref(val) {
                has_literal_secret = true;
                out.push(format!("{key}={REDACTED}"));
            } else if val.contains("://") {
                let (clean, secret) = sanitize_url_str(val);
                if secret {
                    has_literal_secret = true;
                }
                out.push(format!("{key}={clean}"));
            } else if looks_like_secret_value(val) {
                has_literal_secret = true;
                out.push(format!("{key}={REDACTED}"));
            } else {
                out.push(arg.clone());
            }
            i += 1;
            continue;
        }
        if arg.contains("://") {
            let (clean, secret) = sanitize_url_str(arg);
            if secret {
                has_literal_secret = true;
            }
            out.push(clean);
        } else if looks_like_secret_value(arg) {
            has_literal_secret = true;
            out.push(REDACTED.to_string());
        } else {
            out.push(arg.clone());
        }
        i += 1;
    }
    (out, has_literal_secret)
}

fn sanitize_command_str(raw: &str) -> (String, bool) {
    if !raw.chars().any(char::is_whitespace) {
        let single = vec![raw.to_string()];
        let (mut clean, secret) = sanitize_args_list(&single);
        return (clean.pop().unwrap_or_default(), secret);
    }
    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut start: Option<usize> = None;
    for (idx, ch) in raw.char_indices() {
        if ch.is_whitespace() {
            if let Some(s) = start.take() {
                spans.push((s, idx));
            }
        } else if start.is_none() {
            start = Some(idx);
        }
    }
    if let Some(s) = start {
        spans.push((s, raw.len()));
    }
    let tokens: Vec<String> = spans.iter().map(|&(s, e)| raw[s..e].to_string()).collect();
    let (clean_tokens, secret) = sanitize_args_list(&tokens);
    if !secret && clean_tokens == tokens {
        return (raw.to_string(), false);
    }
    let mut out = String::with_capacity(raw.len());
    let mut cursor = 0;
    for ((s, e), clean) in spans.iter().zip(clean_tokens.iter()) {
        out.push_str(&raw[cursor..*s]);
        out.push_str(clean);
        cursor = *e;
    }
    out.push_str(&raw[cursor..]);
    (out, secret)
}

/// Returns a reason if `cfg` carries literal (non-env-reference) credentials
/// in `url`, `command`, or `args` that cannot be safely exported.
/// Ordinary `env` values (converted to variable references) and literal
/// `headers` (dropped by `header_refs`) are handled separately.
pub fn literal_credential_reason(cfg: &Value) -> Option<&'static str> {
    if let Some(url) = cfg.get("url").and_then(Value::as_str)
        && sanitize_url_str(url).1
    {
        return Some("URL contains literal credentials");
    }
    if let Some(cmd) = cfg.get("command").and_then(Value::as_str)
        && sanitize_command_str(cmd).1
    {
        return Some("command contains literal credentials");
    }
    let args = str_list(cfg, "args");
    if sanitize_args_list(&args).1 {
        return Some("args contain literal credentials");
    }
    None
}

/// Ensures no server in `servers` embeds literal credentials in `url`,
/// `command`, or `args`.
pub fn validate_exportable(servers: &[McpSpec]) -> Result<(), String> {
    for s in servers {
        if let Some(reason) = literal_credential_reason(&s.config) {
            return Err(format!(
                "refusing to export MCP server \"{}\": {reason} without an environment variable reference",
                s.name
            ));
        }
    }
    Ok(())
}

fn sanitize_toml_key(name: &str) -> String {
    let key: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if key.is_empty() {
        "server".to_string()
    } else {
        key
    }
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(0x100000001b3)
    })
}

/// Assigns deterministic, TOML-safe, collision-free `[mcp_servers.<key>]` names.
fn codex_server_keys(servers: &[McpSpec]) -> Vec<String> {
    let mut sanitized_names: HashMap<String, BTreeSet<String>> = HashMap::new();
    for s in servers {
        sanitized_names
            .entry(sanitize_toml_key(&s.name))
            .or_default()
            .insert(s.name.clone());
    }

    let mut assigned_by_name: HashMap<String, String> = HashMap::new();
    let mut used: HashSet<String> = HashSet::new();
    let mut bases: Vec<String> = sanitized_names.keys().cloned().collect();
    bases.sort();

    for base in &bases {
        let names = &sanitized_names[base];
        if names.len() == 1 {
            let raw = names.iter().next().unwrap();
            if used.insert(base.clone()) {
                assigned_by_name.insert(raw.clone(), base.clone());
            }
        } else if names.contains(base) && used.insert(base.clone()) {
            assigned_by_name.insert(base.clone(), base.clone());
        }
    }

    for base in &bases {
        for raw in &sanitized_names[base] {
            if assigned_by_name.contains_key(raw) {
                continue;
            }
            let hash = fnv1a_64(raw.as_bytes()) as u32;
            let mut candidate = format!("{base}_{hash:08x}");
            let mut n = 2u32;
            while !used.insert(candidate.clone()) {
                candidate = format!("{base}_{hash:08x}_{n}");
                n += 1;
            }
            assigned_by_name.insert(raw.clone(), candidate);
        }
    }

    let mut emitted: HashSet<String> = HashSet::new();
    servers
        .iter()
        .map(|s| {
            let key = assigned_by_name
                .get(&s.name)
                .cloned()
                .unwrap_or_else(|| sanitize_toml_key(&s.name));
            if emitted.insert(key.clone()) {
                key
            } else {
                let scoped = format!(
                    "{}\0{}\0{}",
                    s.name,
                    s.source,
                    s.project_path.as_deref().unwrap_or("")
                );
                let hash = fnv1a_64(scoped.as_bytes()) as u32;
                let mut candidate = format!("{key}_{hash:08x}");
                let mut n = 2u32;
                while !emitted.insert(candidate.clone()) || !used.insert(candidate.clone()) {
                    candidate = format!("{key}_{hash:08x}_{n}");
                    n += 1;
                }
                candidate
            }
        })
        .collect()
}

/// The env var a Claude `env`/`headers` value points at: `${NAME}` or
/// `${NAME:-default}` gives NAME, any literal (a secret) the entry's own key.
fn env_ref(key: &str, value: &Value) -> String {
    value
        .as_str()
        .and_then(|v| v.strip_prefix("${"))
        .and_then(|v| v.split_once('}'))
        .map(|(n, _)| n.split(":-").next().unwrap_or(n).to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| key.to_string())
}

fn is_remote(cfg: &Value) -> bool {
    cfg.get("url").is_some_and(Value::is_string)
}

fn str_list(cfg: &Value, key: &str) -> Vec<String> {
    cfg.get(key)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

/// `(key, referenced variable)` of `env` or `headers`, sorted.
fn ref_pairs(cfg: &Value, key: &str) -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = cfg
        .get(key)
        .and_then(Value::as_object)
        .map(|m| m.iter().map(|(k, val)| (k.clone(), env_ref(k, val))).collect())
        .unwrap_or_default();
    v.sort();
    v
}

/// Header values that are references only; a literal header (a token) is dropped.
fn header_refs(cfg: &Value) -> Vec<(String, String)> {
    let literal = |k: &str| cfg["headers"][k].as_str().is_some_and(|v| !v.starts_with("${"));
    ref_pairs(cfg, "headers").into_iter().filter(|(k, _)| !literal(k)).collect()
}

fn toml_str(s: &str) -> String {
    let mut o = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

fn toml_list(items: &[String]) -> String {
    format!("[{}]", items.iter().map(|i| toml_str(i)).collect::<Vec<_>>().join(", "))
}

/// Checked Codex export: refuses servers containing literal credentials in
/// `url`, `command`, or `args`.
pub fn try_to_codex_toml(servers: &[McpSpec]) -> Result<String, String> {
    validate_exportable(servers)?;
    Ok(to_codex_toml(servers))
}

/// Codex `[mcp_servers.<name>]` tables. Env values are not copied: Codex
/// passes the named variables through from its own environment (`env_vars`).
/// Servers carrying literal credentials in `url`, `command`, or `args` are
/// omitted; colliding table keys receive stable unique suffixes.
pub fn to_codex_toml(servers: &[McpSpec]) -> String {
    let exportable: Vec<McpSpec> = servers
        .iter()
        .filter(|s| literal_credential_reason(&s.config).is_none())
        .cloned()
        .collect();
    let keys = codex_server_keys(&exportable);
    let mut out = String::new();
    for (s, name) in exportable.iter().zip(keys.iter()) {
        out.push_str(&format!("[mcp_servers.{name}]\n"));
        let cfg = &s.config;
        if is_remote(cfg) {
            out.push_str(&format!("url = {}\n", toml_str(cfg["url"].as_str().unwrap_or_default())));
            let h = header_refs(cfg);
            if !h.is_empty() {
                let pairs: Vec<String> = h.iter().map(|(k, v)| format!("{} = {}", toml_str(k), toml_str(v))).collect();
                out.push_str(&format!("env_http_headers = {{ {} }}\n", pairs.join(", ")));
            }
        } else {
            out.push_str(&format!("command = {}\n", toml_str(cfg["command"].as_str().unwrap_or_default())));
            out.push_str(&format!("args = {}\n", toml_list(&str_list(cfg, "args"))));
            let vars: Vec<String> = ref_pairs(cfg, "env").into_iter().map(|(_, v)| v).collect();
            if !vars.is_empty() {
                out.push_str(&format!("env_vars = {}\n", toml_list(&vars)));
            }
        }
        out.push('\n');
    }
    out
}

/// Checked Gemini CLI export: refuses servers containing literal credentials in
/// `url`, `command`, or `args`.
pub fn try_to_gemini_json(servers: &[McpSpec]) -> Result<Value, String> {
    validate_exportable(servers)?;
    Ok(to_gemini_json(servers))
}

/// Gemini CLI `mcpServers`; values are `$NAME` references Gemini expands.
/// Servers carrying literal credentials in `url`, `command`, or `args` are
/// omitted.
pub fn to_gemini_json(servers: &[McpSpec]) -> Value {
    let mut m = serde_json::Map::new();
    for s in servers {
        if literal_credential_reason(&s.config).is_some() {
            continue;
        }
        let cfg = &s.config;
        let mut o = serde_json::Map::new();
        if is_remote(cfg) {
            let key = if cfg["type"].as_str().is_some_and(|t| t.eq_ignore_ascii_case("sse")) { "url" } else { "httpUrl" };
            o.insert(key.into(), cfg["url"].clone());
            let h: serde_json::Map<String, Value> =
                header_refs(cfg).into_iter().map(|(k, v)| (k, Value::from(format!("${v}")))).collect();
            if !h.is_empty() {
                o.insert("headers".into(), h.into());
            }
        } else {
            o.insert("command".into(), cfg["command"].clone());
            o.insert("args".into(), str_list(cfg, "args").into());
            let e: serde_json::Map<String, Value> =
                ref_pairs(cfg, "env").into_iter().map(|(k, v)| (k, Value::from(format!("${v}")))).collect();
            if !e.is_empty() {
                o.insert("env".into(), e.into());
            }
        }
        m.insert(s.name.clone(), o.into());
    }
    m.into()
}

/// Checked opencode export: refuses servers containing literal credentials in
/// `url`, `command`, or `args`.
pub fn try_to_opencode_json(servers: &[McpSpec]) -> Result<Value, String> {
    validate_exportable(servers)?;
    Ok(to_opencode_json(servers))
}

/// opencode `mcp` section; values are `{env:NAME}` references.
/// Servers carrying literal credentials in `url`, `command`, or `args` are
/// omitted.
pub fn to_opencode_json(servers: &[McpSpec]) -> Value {
    let mut m = serde_json::Map::new();
    for s in servers {
        if literal_credential_reason(&s.config).is_some() {
            continue;
        }
        let cfg = &s.config;
        let mut o = serde_json::Map::new();
        o.insert("enabled".into(), true.into());
        if is_remote(cfg) {
            o.insert("type".into(), "remote".into());
            o.insert("url".into(), cfg["url"].clone());
            let h: serde_json::Map<String, Value> =
                header_refs(cfg).into_iter().map(|(k, v)| (k, Value::from(format!("{{env:{v}}}")))).collect();
            if !h.is_empty() {
                o.insert("headers".into(), h.into());
            }
        } else {
            o.insert("type".into(), "local".into());
            let mut cmd = vec![cfg["command"].as_str().unwrap_or_default().to_string()];
            cmd.extend(str_list(cfg, "args"));
            o.insert("command".into(), cmd.into());
            let e: serde_json::Map<String, Value> =
                ref_pairs(cfg, "env").into_iter().map(|(k, v)| (k, Value::from(format!("{{env:{v}}}")))).collect();
            if !e.is_empty() {
                o.insert("environment".into(), e.into());
            }
        }
        m.insert(s.name.clone(), o.into());
    }
    m.into()
}

fn has_scripts_dir(skill_dir: &Path) -> bool {
    let scripts: PathBuf = skill_dir.join("scripts");
    scripts.is_dir()
}

/// Parse `name:` and `description:` from optional YAML frontmatter (`--- ... ---`).
pub fn parse_skill_frontmatter(content: &str) -> (Option<String>, Option<String>) {
    let mut lines = content.lines();
    if lines.next().map(str::trim) != Some("---") {
        return (None, None);
    }
    let (mut name, mut desc) = (None, None);
    for line in lines {
        let trimmed = line.trim();
        if trimmed == "---" {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let val = v.trim().trim_matches('"').trim_matches('\'').trim();
            if val.is_empty() {
                continue;
            }
            match k.trim() {
                "name" if name.is_none() => name = Some(val.to_string()),
                "description" if desc.is_none() => desc = Some(val.to_string()),
                _ => {}
            }
        }
    }
    (name, desc)
}

fn first_non_empty_line(content: &str) -> String {
    content
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("---") && !l.starts_with('#'))
        .unwrap_or("Skill z Claude Code")
        .chars()
        .take(160)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn specs() -> Vec<McpSpec> {
        let root: Value = serde_json::from_str(
            r#"{"mcpServers":{
              "crm":{"command":"node","args":["a.js","--x"],"env":{"CRM_TOKEN":"super-secret-value","K2":"${OTHER}"}},
              "web":{"type":"http","url":"https://h/mcp","headers":{"Authorization":"Bearer literal","X-Key":"${WEB_KEY}"}},
              "ev":{"type":"sse","url":"https://h/sse"}}}"#,
        )
        .unwrap();
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join(".claude.json"), root.to_string()).unwrap();
        read_mcp_specs(dir.path(), &[])
    }

    #[test]
    fn translates_claude_mcp_to_codex_toml_with_references_only() {
        let toml = to_codex_toml(&specs());
        assert!(toml.contains("[mcp_servers.crm]\ncommand = \"node\"\nargs = [\"a.js\", \"--x\"]\n"));
        assert!(toml.contains("env_vars = [\"CRM_TOKEN\", \"OTHER\"]"));
        assert!(toml.contains("url = \"https://h/mcp\""));
        assert!(toml.contains("env_http_headers = { \"X-Key\" = \"WEB_KEY\" }"));
        assert!(!toml.contains("super-secret-value") && !toml.contains("literal"));
    }

    #[test]
    fn translates_claude_mcp_to_gemini_and_opencode_json() {
        let g = to_gemini_json(&specs());
        assert_eq!(g["crm"]["command"], "node");
        assert_eq!(g["crm"]["env"]["CRM_TOKEN"], "$CRM_TOKEN");
        assert_eq!(g["crm"]["env"]["K2"], "$OTHER");
        assert_eq!(g["web"]["httpUrl"], "https://h/mcp");
        assert_eq!(g["web"]["headers"]["X-Key"], "$WEB_KEY");
        assert!(g["web"]["headers"].get("Authorization").is_none());
        assert_eq!(g["ev"]["url"], "https://h/sse");
        assert!(!g.to_string().contains("super-secret-value"));
        let o = to_opencode_json(&specs());
        assert_eq!(o["crm"]["command"], serde_json::json!(["node", "a.js", "--x"]));
        assert_eq!(o["crm"]["environment"]["CRM_TOKEN"], "{env:CRM_TOKEN}");
        assert_eq!(o["web"]["type"], "remote");
    }

    #[test]
    fn finds_plugin_skills() {
        let dir = tempdir().unwrap();
        let sk = dir.path().join(".claude/plugins/cache/m/p/1.0/skills/deploy");
        std::fs::create_dir_all(&sk).unwrap();
        std::fs::write(sk.join("SKILL.md"), "---\nname: deploy\ndescription: d\n---\n").unwrap();
        let s = discover_all(dir.path(), &[]);
        assert_eq!(s.skills.len(), 1);
        assert_eq!(s.skills[0].source, "claude-plugin");
    }

    #[test]
    fn discovers_mcp_servers_and_skills_without_leaking_secrets() {
        let dir = tempdir().unwrap();
        let home = dir.path();

        // ~/.claude.json with global + project MCPs
        std::fs::write(
            home.join(".claude.json"),
            r#"{
              "mcpServers": {
                "company-crm": {
                  "type": "http",
                  "url": "https://crm.internal/mcp",
                  "env": { "CRM_TOKEN": "super-secret-value" }
                },
                "allegro-mcp": {
                  "command": "node",
                  "args": ["/opt/allegro/index.js"]
                }
              }
            }"#,
        )
        .unwrap();

        // ~/.claude/skills/db-rules/SKILL.md
        let skill_dir = home.join(".claude/skills/db-rules");
        std::fs::create_dir_all(skill_dir.join("scripts")).unwrap();
        std::fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: db-rules\ndescription: \"Reguly migracji bazy CRM\"\n---\n# Body\n",
        )
        .unwrap();

        let summary = discover_all(home, &[]);
        assert!(summary.claude_config_found);
        assert_eq!(summary.mcp_servers.len(), 2);
        let crm = summary
            .mcp_servers
            .iter()
            .find(|s| s.name == "company-crm")
            .unwrap();
        assert_eq!(crm.transport, McpTransport::Http);
        assert_eq!(crm.env_keys, vec!["CRM_TOKEN"]);

        assert_eq!(summary.skills.len(), 1);
        assert_eq!(summary.skills[0].name, "db-rules");
        assert_eq!(summary.skills[0].description, "Reguly migracji bazy CRM");
        assert!(summary.skills[0].has_scripts);
    }

    #[test]
    fn redacts_url_command_and_arg_credentials_and_refuses_literal_export() {
        let dir = tempdir().unwrap();
        let home = dir.path();
        std::fs::write(
            home.join(".claude.json"),
            r#"{
              "mcpServers": {
                "url-secret": {
                  "type": "http",
                  "url": "https://user:url-pass-99@crm.internal/mcp?api_key=qs-secret-77&mode=read#access_token=frag-secret-55"
                },
                "arg-secret": {
                  "command": "node --token=cmd-secret-44 server.js",
                  "args": [
                    "--api-key", "arg-secret-33",
                    "-H", "Authorization: Bearer hdr-secret-22",
                    "CRM_TOKEN=assign-secret-11",
                    "--ok", "${SAFE_VAR}",
                    "--tls-key", "--key", "/etc/ssl/client.key"
                  ]
                },
                "env-ref-ok": {
                  "type": "http",
                  "url": "https://crm.internal/mcp?token=${CRM_TOKEN}",
                  "headers": { "Authorization": "${AUTH_HEADER}" }
                },
                "fallback-secret": {
                  "type": "http",
                  "url": "https://crm.internal/mcp?token=${CRM_TOKEN:-fallback-secret-88}"
                }
              }
            }"#,
        )
        .unwrap();

        let summary = discover_all(home, &[]);
        let dumped = serde_json::to_string(&summary).unwrap();
        for secret in [
            "url-pass-99",
            "qs-secret-77",
            "frag-secret-55",
            "cmd-secret-44",
            "arg-secret-33",
            "hdr-secret-22",
            "assign-secret-11",
            "fallback-secret-88",
        ] {
            assert!(!dumped.contains(secret), "leaked {secret} in {dumped}");
        }
        let url_srv = summary.mcp_servers.iter().find(|s| s.name == "url-secret").unwrap();
        assert_eq!(
            url_srv.url.as_deref(),
            Some("https://crm.internal/mcp?api_key=REDACTED&mode=read#access_token=REDACTED")
        );
        let ok_srv = summary.mcp_servers.iter().find(|s| s.name == "env-ref-ok").unwrap();
        assert_eq!(
            ok_srv.url.as_deref(),
            Some("https://crm.internal/mcp?token=${CRM_TOKEN}")
        );

        let all_specs = read_mcp_specs(home, &[]);
        assert!(try_to_codex_toml(&all_specs).is_err());
        assert!(try_to_gemini_json(&all_specs).is_err());
        assert!(try_to_opencode_json(&all_specs).is_err());

        // Unchecked exporters still refuse to emit literal-credential entries.
        let toml = to_codex_toml(&all_specs);
        assert!(toml.contains("[mcp_servers.env-ref-ok]"));
        assert!(!toml.contains("url-secret") && !toml.contains("arg-secret") && !toml.contains("fallback-secret"));
        let gemini = to_gemini_json(&all_specs);
        assert!(gemini.get("env-ref-ok").is_some());
        assert!(gemini.get("url-secret").is_none());
        assert!(gemini.get("arg-secret").is_none());
        let opencode = to_opencode_json(&all_specs);
        assert!(opencode.get("env-ref-ok").is_some());
        assert!(opencode.get("url-secret").is_none());
        assert!(opencode.get("arg-secret").is_none());
    }

    #[test]
    fn preserves_project_scope_and_same_named_connectors_across_projects() {
        let dir = tempdir().unwrap();
        let home = dir.path().join("home");
        let proj_a = dir.path().join("proj-a");
        let proj_b = dir.path().join("proj-b");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&proj_a).unwrap();
        std::fs::create_dir_all(&proj_b).unwrap();

        let proj_a_str = proj_a.display().to_string();
        let proj_b_str = proj_b.display().to_string();
        let mut projects = serde_json::Map::new();
        projects.insert(
            proj_a_str.clone(),
            serde_json::json!({
                "mcpServers": {
                    "only-a": { "type": "http", "url": "https://a.example/mcp" }
                }
            }),
        );
        std::fs::write(
            home.join(".claude.json"),
            serde_json::json!({
                "mcpServers": {
                    "crm": { "type": "http", "url": "https://global.example/mcp" }
                },
                "projects": projects
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            proj_a.join(".mcp.json"),
            r#"{"mcpServers":{"crm":{"type":"http","url":"https://a-crm.example/mcp"}}}"#,
        )
        .unwrap();
        std::fs::write(
            proj_b.join(".mcp.json"),
            r#"{"mcpServers":{"crm":{"type":"http","url":"https://b-crm.example/mcp"}}}"#,
        )
        .unwrap();

        let specs = read_mcp_specs(&home, &[proj_a_str.clone(), proj_b_str.clone()]);
        assert_eq!(specs.len(), 4);
        let global_crm = specs.iter().find(|s| s.name == "crm" && s.is_global()).unwrap();
        assert_eq!(global_crm.source, "~/.claude.json");
        assert_eq!(global_crm.config["url"], "https://global.example/mcp");

        let only_a = specs.iter().find(|s| s.name == "only-a").unwrap();
        assert_eq!(only_a.scope, McpScope::Project);
        assert_eq!(only_a.project_path.as_deref(), Some(proj_a_str.as_str()));

        let a_crm = specs
            .iter()
            .find(|s| s.name == "crm" && s.project_path.as_deref() == Some(proj_a_str.as_str()))
            .unwrap();
        assert_eq!(a_crm.source, ".mcp.json");
        assert_eq!(a_crm.config["url"], "https://a-crm.example/mcp");

        let b_crm = specs
            .iter()
            .find(|s| s.name == "crm" && s.project_path.as_deref() == Some(proj_b_str.as_str()))
            .unwrap();
        assert_eq!(b_crm.source, ".mcp.json");
        assert_eq!(b_crm.config["url"], "https://b-crm.example/mcp");
    }

    #[test]
    fn codex_toml_resolves_sanitized_name_collisions_uniquely() {
        let mk = |name: &str, url: &str| McpSpec {
            name: name.into(),
            config: serde_json::json!({ "type": "http", "url": url }),
            source: "~/.claude.json".into(),
            scope: McpScope::Global,
            project_path: None,
        };
        let servers = vec![
            mk("crm.api", "https://dot.example/mcp"),
            mk("crm_api", "https://underscore.example/mcp"),
            mk("crm/api", "https://slash.example/mcp"),
        ];
        let toml_a = try_to_codex_toml(&servers).unwrap();
        let headers: Vec<&str> = toml_a
            .lines()
            .filter(|l| l.starts_with("[mcp_servers."))
            .collect();
        assert_eq!(headers.len(), 3);
        let unique: HashSet<&str> = headers.iter().copied().collect();
        assert_eq!(unique.len(), 3, "duplicate TOML table headers in:\n{toml_a}");
        assert!(headers.contains(&"[mcp_servers.crm_api]"));

        // Stable regardless of input ordering.
        let mut reversed = servers;
        reversed.reverse();
        let toml_b = try_to_codex_toml(&reversed).unwrap();
        let mut headers_a = headers;
        let mut headers_b: Vec<&str> = toml_b
            .lines()
            .filter(|l| l.starts_with("[mcp_servers."))
            .collect();
        headers_a.sort();
        headers_b.sort();
        assert_eq!(headers_a, headers_b);
    }
}
