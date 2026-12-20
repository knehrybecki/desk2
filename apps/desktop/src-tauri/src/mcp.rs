//! Local loopback MCP server named `"desk"`.
//!
//! Binds strictly to `127.0.0.1:0` (ephemeral loopback port, never on a public
//! interface) and speaks MCP Streamable HTTP (JSON-RPC 2.0 over HTTP/1.1 at
//! `POST /mcp`). Every agent session launched by Desk (Claude, Codex, Gemini)
//! receives its own cryptographically random bearer token via environment
//! variables (`DESK_MCP_TOKEN`, `DESK_MCP_AUTH`) — never written literally to
//! config files, logs, or the repository.
//!
//! - Read tools (`list_projects`, `list_sessions`, `list_bots`,
//!   `list_workflows`, `account_limits`, `ci_status`, `read_plan`) require no
//!   approval and are counted per agent rather than logged individually.
//! - Write tools (`create_bot`, `update_bot`, `run_workflow`, `open_session`,
//!   `create_worktree`, `add_plan_item`, `notify_owner`) pass Rust-enforced
//!   hard limits and per-agent daily write limits, then block for owner
//!   approval on desktop or a paired phone (reusing `remote::PermissionRequest`).
//! - Every write call is persisted in `<support>/mcp-state.json` with redacted
//!   arguments and result summaries.

use crate::accounts::{
    AccountUsage, prepare_json_merge, read_json_object, read_optional_text,
    replace_named_block, write_atomic, write_json,
};
use crate::automations::{
    self, Bot, BotSpec, PermissionMode, Permissions, Reply, Trigger,
};
use crate::claude_import::{self, McpScope, McpSpec};
use crate::discovery::Project;
use crate::orchestrator;
use crate::remote::{PermissionRequest, RemoteSession};
use crate::review::PrCheck;
use crate::workflow::{Edge, NodeMode, NodeStatus};
use base64::Engine;
use chrono::{Datelike, Local};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::net::{SocketAddr, TcpListener as StdTcpListener};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

pub const SERVER_NAME: &str = "desk";
pub const MCP_PATH: &str = "/mcp";
pub const DEFAULT_DAILY_LIMIT: u32 = crate::layout::DEFAULT_MCP_DAILY_LIMIT;
pub const MAX_DAILY_LIMIT: u32 = 500;
pub const APPROVAL_TIMEOUT_SECS: u64 = crate::hooks::PERMISSION_WAIT_SECS;
const MAX_LOG_ENTRIES: usize = 500;
const MAX_PLAN_ITEMS: usize = 500;
const MAX_SUMMARY_CHARS: usize = 400;
const MAX_DETAIL_CHARS: usize = 1200;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 256 * 1024;
const HTTP_IO_TIMEOUT: Duration = Duration::from_secs(10);
const STALE_REAP_GRACE_MS: i64 = 15_000;
const STATE_VERSION: u32 = 1;
const MAX_DAILY_COUNT_DAYS: usize = 32;

const CODEX_BEGIN: &str = "# >>> desk local mcp server (managed per active Desk session)";
const CODEX_END: &str = "# <<< desk local mcp server";

const SUPPORTED_PROTOCOLS: &[&str] = &["2025-03-26", "2024-11-05"];
pub const READ_TOOLS: &[&str] = &[
    "list_projects",
    "list_sessions",
    "list_bots",
    "list_workflows",
    "account_limits",
    "ci_status",
    "read_plan",
];
pub const WRITE_TOOLS: &[&str] = &[
    "create_bot",
    "update_bot",
    "run_workflow",
    "open_session",
    "create_worktree",
    "add_plan_item",
    "notify_owner",
];

/// Agents that receive automatic per-session MCP registration.
pub const REGISTERED_AGENTS: &[&str] = &["claude", "codex", "gemini"];

/// Normalized JSON argument keys rejected on every write tool call (hard limits).
const FORBIDDEN_ARG_KEYS: &[&str] = &[
    "permissions",
    "permission",
    "permissionmode",
    "approvalmode",
    "approvals",
    "disableapprovals",
    "requireapproval",
    "allowedtools",
    "bypasspermissions",
    "skippermissions",
    "yolo",
    "unlock",
    "unlockdesk",
    "disablelock",
    "lock",
    "lockdesk",
    "installbuild",
    "replacebuild",
    "updateinstall",
    "install",
    "installer",
    "deletebot",
    "deleteproject",
    "delete",
    "removebot",
    "removeproject",
    "command",
    "env",
    "settings",
    "mcpconfig",
    "mcpenabled",
    "mcpdailylimit",
    "mcplimit",
    "writelimit",
    "agentdailylimit",
];

/// Normalized JSON argument keys whose values are always masked in summaries.
const SENSITIVE_ARG_KEYS: &[&str] = &[
    "token",
    "secret",
    "password",
    "passwd",
    "pwd",
    "apikey",
    "auth",
    "authorization",
    "proxyauthorization",
    "cookie",
    "setcookie",
    "credential",
    "credentials",
    "privatekey",
    "accesstoken",
    "refreshtoken",
    "sessiontoken",
    "clientsecret",
    "signingsecret",
    "webhooksecret",
    "dsn",
    "databaseurl",
    "redisurl",
    "connectionstring",
    "bearertoken",
    "idtoken",
];

pub const APPROVAL_EVENT: &str = "mcp://approval";
pub const ACTION_LOG_EVENT: &str = "mcp://action-log";
pub const NOTIFICATION_EVENT: &str = "mcp://notification";

// ── Public types (match packages/protocol/src/index.ts) ─────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionDecision {
    Approved,
    Denied,
    Timeout,
    Blocked,
    LimitExceeded,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingApproval {
    pub id: String,
    pub agent: String,
    pub session_slug: String,
    pub tool: String,
    pub title: String,
    pub summary: String,
    pub details: String,
    pub input_truncated: bool,
    pub ts: u64,
    pub expires_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionLogEntry {
    pub id: String,
    pub agent: String,
    pub session: String,
    pub tool: String,
    pub args_summary: String,
    pub decision: ActionDecision,
    pub decided_by: Option<String>,
    pub ts_ms: i64,
    pub ok: bool,
    pub result: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    pub daily_limit: u32,
    pub running: bool,
    pub port: Option<u16>,
    pub active_sessions: usize,
    pub today_counts: BTreeMap<String, u32>,
    pub read_counts: BTreeMap<String, u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanItem {
    pub id: String,
    pub project_path: String,
    pub title: String,
    pub notes: String,
    pub status: String,
    pub created_by: String,
    pub created_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationEvent {
    pub title: String,
    pub body: String,
    pub agent: String,
    pub session: String,
}

/// Safe workflow snapshot returned to MCP agents (never includes `decisionId`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowNodeSummary {
    pub id: String,
    pub role: String,
    pub agent: String,
    pub account_id: String,
    pub mode: NodeMode,
    pub require_approval: bool,
    pub status: NodeStatus,
    pub summary: String,
    pub task: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowSummary {
    pub id: String,
    pub name: String,
    pub project_path: String,
    pub run_state: String,
    pub nodes: Vec<WorkflowNodeSummary>,
    pub edges: Vec<Edge>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BotPatch {
    pub name: Option<String>,
    pub avatar: Option<String>,
    pub prompt: Option<String>,
    pub agent: Option<String>,
    pub project_path: Option<String>,
    pub triggers: Option<Vec<Trigger>>,
    pub replies: Option<Vec<Reply>>,
    pub daily_limit: Option<Option<u32>>,
    pub paused: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenSessionRequest {
    pub project_path: String,
    pub agent: String,
    pub instance: u32,
    pub account: Option<String>,
    pub resume: Option<String>,
}

/// Environment, argv and optional Claude config passed only to this launch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRegistration {
    pub env: Vec<(&'static str, String)>,
    /// Passed to Claude as `--mcp-config <path>`.
    pub claude_config: Option<PathBuf>,
    /// Repeatable Codex `--config` overrides. These contain env references, not tokens.
    pub args: Vec<String>,
}

/// Host boundary so `McpEngine` is testable without Tauri.
pub trait McpHost: Send + Sync + 'static {
    fn list_projects(&self) -> Vec<Project>;
    fn list_sessions(&self) -> Vec<RemoteSession>;
    fn list_bots(&self) -> Vec<Bot>;
    fn bot_by_id(&self, id: &str) -> Option<Bot> {
        self.list_bots().into_iter().find(|b| b.id == id)
    }
    fn list_workflows(&self) -> Vec<WorkflowSummary>;
    fn workflow_summary(&self, id: &str) -> Result<WorkflowSummary, String> {
        self.list_workflows()
            .into_iter()
            .find(|w| w.id == id)
            .ok_or_else(|| format!("unknown workflow: {id}"))
    }
    fn account_limits(&self, agents: &[String]) -> Vec<AccountUsage>;
    fn ci_status(&self, project_path: &str, pr: Option<u64>) -> Result<Vec<PrCheck>, String>;
    fn is_locked(&self) -> bool;
    fn is_known_project(&self, project_path: &str) -> bool;
    /// Returns whether `agent` is installed and safe to launch without running an installer.
    fn is_agent_installed(&self, agent: &str) -> bool;
    fn create_bot(&self, spec: BotSpec) -> Result<Bot, String>;
    fn update_bot(&self, id: &str, patch: BotPatch) -> Result<Bot, String>;
    fn run_workflow(&self, id: &str) -> Result<(), String>;
    fn open_session(&self, req: OpenSessionRequest) -> Result<String, String>;
    fn create_worktree(&self, project_path: &str, group: &str, name: &str) -> Result<PathBuf, String>;
    fn notify_owner(&self, agent: &str, session: &str, title: &str, body: &str) -> Result<(), String>;
    fn on_approvals_changed(&self, _pending: Vec<PendingApproval>) {}
    fn on_action_logged(&self, _entry: ActionLogEntry) {}
}

/// Managed Tauri state wrapper.
pub struct AppMcp(pub Arc<McpEngine>);

// ── Internal persisted state ────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PersistedState {
    version: u32,
    daily_counts: BTreeMap<String, BTreeMap<String, u32>>,
    read_counts: BTreeMap<String, u64>,
    action_log: Vec<ActionLogEntry>,
}

impl Default for PersistedState {
    fn default() -> Self {
        Self {
            version: STATE_VERSION,
            daily_counts: BTreeMap::new(),
            read_counts: BTreeMap::new(),
            action_log: Vec::new(),
        }
    }
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LocalMcpManifest {
    claude_files: BTreeSet<String>,
    codex_files: BTreeSet<String>,
    gemini_files: BTreeSet<String>,
}

#[derive(Debug, Clone)]
struct ActiveSession {
    slug: String,
    agent: String,
    project_path: String,
    token: String,
    config_path: Option<PathBuf>,
    registered_ms: i64,
}

struct ApprovalDecision {
    allow: bool,
    decided_by: String,
}

struct PendingEntry {
    info: PendingApproval,
    tx: mpsc::Sender<ApprovalDecision>,
}

struct EngineInner {
    enabled: bool,
    daily_limit: u32,
    port: Option<u16>,
    error: Option<String>,
    sessions: HashMap<String, ActiveSession>,
    pending: HashMap<String, PendingEntry>,
    state: PersistedState,
}

pub struct McpEngine {
    support_dir: PathBuf,
    host: Arc<dyn McpHost>,
    approval_timeout: Duration,
    inner: Mutex<EngineInner>,
    fs_lock: Mutex<()>,
    shutdown_tx: Mutex<Option<watch::Sender<bool>>>,
    seq: AtomicU64,
    stopped: AtomicBool,
}

// ── Helpers ─────────────────────────────────────────────────────────────────

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

fn now_ms() -> i64 {
    Local::now().timestamp_millis()
}

fn today_key() -> String {
    let d = Local::now().date_naive();
    format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day())
}

fn generate_token() -> String {
    let bytes: [u8; 32] = rand::random();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn normalize_key_name(key: &str) -> String {
    key.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn clip_chars(text: &str, max: usize) -> (String, bool) {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max {
        return (trimmed.to_string(), false);
    }
    let mut out: String = trimmed.chars().take(max).collect();
    out.push('…');
    (out, true)
}

fn redact_text(text: &str, session_token: Option<&str>) -> String {
    let mut cleaned = automations::redact(text);
    if let Some(tok) = session_token
        && !tok.is_empty()
    {
        cleaned = cleaned.replace(tok, "[REDACTED]");
    }
    cleaned
}

fn redact_json_value(v: &Value, session_token: Option<&str>) -> Value {
    match v {
        Value::Object(map) => {
            let mut out = Map::new();
            for (k, val) in map {
                let norm = normalize_key_name(k);
                if SENSITIVE_ARG_KEYS.contains(&norm.as_str()) {
                    out.insert(k.clone(), Value::String("[REDACTED]".into()));
                } else {
                    out.insert(k.clone(), redact_json_value(val, session_token));
                }
            }
            Value::Object(out)
        }
        Value::Array(arr) => {
            Value::Array(arr.iter().map(|x| redact_json_value(x, session_token)).collect())
        }
        Value::String(s) => Value::String(redact_text(s, session_token)),
        other => other.clone(),
    }
}

pub(crate) fn summarize_args(args: &Value, session_token: Option<&str>) -> String {
    let scrubbed = redact_json_value(args, session_token);
    let raw = serde_json::to_string(&scrubbed).unwrap_or_else(|_| "{}".into());
    clip_chars(&redact_text(&raw, session_token), MAX_SUMMARY_CHARS).0
}

fn state_path(support: &Path) -> PathBuf {
    support.join("mcp-state.json")
}

fn plan_path(support: &Path) -> PathBuf {
    support.join("plan.json")
}

fn manifest_path(support: &Path) -> PathBuf {
    support.join("desk-mcp-manifest.json")
}

fn sessions_dir(support: &Path) -> PathBuf {
    support.join("mcp-sessions")
}

fn load_state(support: &Path) -> PersistedState {
    let path = state_path(support);
    let Ok(text) = std::fs::read_to_string(path) else {
        return PersistedState::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save_state(support: &Path, state: &PersistedState) -> Result<(), String> {
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    write_atomic(&state_path(support), text.as_bytes())
}

fn load_plan_items(support: &Path) -> Vec<PlanItem> {
    let Ok(text) = std::fs::read_to_string(plan_path(support)) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save_plan_items(support: &Path, items: &[PlanItem]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    write_atomic(&plan_path(support), text.as_bytes())
}

fn load_manifest(support: &Path) -> LocalMcpManifest {
    let Ok(text) = std::fs::read_to_string(manifest_path(support)) else {
        return LocalMcpManifest::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save_manifest(support: &Path, manifest: &LocalMcpManifest) -> Result<(), String> {
    let text = serde_json::to_string_pretty(manifest).map_err(|e| e.to_string())?;
    write_atomic(&manifest_path(support), text.as_bytes())
}

fn safe_filename(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= 200
        && !slug.contains("..")
        && slug
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn mcp_spec_for_url(url: &str) -> McpSpec {
    McpSpec {
        name: SERVER_NAME.to_string(),
        config: json!({
            "type": "http",
            "url": url,
            "headers": {
                "Authorization": "${DESK_MCP_AUTH}"
            }
        }),
        source: "desk-local-mcp".to_string(),
        scope: McpScope::Global,
        project_path: None,
    }
}

fn claude_mcp_json(url: &str) -> Value {
    json!({
        "mcpServers": {
            SERVER_NAME: {
                "type": "http",
                "url": url,
                "headers": {
                    "Authorization": "Bearer ${DESK_MCP_TOKEN}"
                }
            }
        }
    })
}

fn remove_codex_config_entry(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let existing = read_optional_text(path)?;
    let next = replace_named_block(&existing, "", CODEX_BEGIN, CODEX_END)?;
    if next != existing {
        write_atomic(path, next.as_bytes())?;
    }
    Ok(())
}

fn remove_gemini_config_entry(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let mut prev = BTreeSet::new();
    prev.insert(SERVER_NAME.to_string());
    let empty = Value::Object(Map::new());
    let (merged, _) = prepare_json_merge(path, read_json_object(path)?, "mcpServers", &empty, &prev)?;
    write_json(path, &merged)
}

/// Hard-limit guard enforced in Rust for every MCP tool call.
/// Refuses unknown/forbidden tool names and forbidden keys anywhere in arguments.
pub fn check_hard_limits(tool: &str, args: &Value) -> Result<(), String> {
    if !READ_TOOLS.contains(&tool) && !WRITE_TOOLS.contains(&tool) {
        return Err(format!(
            "hard limit: tool '{tool}' is forbidden or does not exist"
        ));
    }
    if WRITE_TOOLS.contains(&tool) {
        if !args.is_object() {
            return Err("tool arguments must be a JSON object".into());
        }
        check_forbidden_keys(args, "")?;
    }
    Ok(())
}

fn check_forbidden_keys(value: &Value, path: &str) -> Result<(), String> {
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                let norm = normalize_key_name(k);
                let field = if path.is_empty() {
                    k.clone()
                } else {
                    format!("{path}.{k}")
                };
                if FORBIDDEN_ARG_KEYS.contains(&norm.as_str()) {
                    return Err(format!(
                        "hard limit: argument '{field}' is forbidden (agents cannot change permissions, approvals, lock state, delete projects/bots, or install builds)"
                    ));
                }
                check_forbidden_keys(v, &field)?;
            }
            Ok(())
        }
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                check_forbidden_keys(item, &format!("{path}[{i}]"))?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

/// Read the selected account's Codex configuration only to avoid shadowing a
/// user-defined MCP server. Desk never installs new blocks in this file.
fn codex_account_config(home: &Path, account_env: &[(String, String)]) -> PathBuf {
    account_env
        .iter()
        .find(|(k, _)| k == "CODEX_HOME")
        .map(|(_, v)| PathBuf::from(v))
        .or_else(|| std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()).map(PathBuf::from))
        .unwrap_or_else(|| home.join(".codex"))
        .join("config.toml")
}

const GEMINI_DEFAULTS: &str = "GEMINI_CLI_SYSTEM_DEFAULTS_PATH";

/// Add the per-session Gemini file only in an empty defaults slot, never
/// replacing administrator defaults or the separate system overrides layer.
fn can_use_gemini_defaults() -> bool {
    if std::env::var_os(GEMINI_DEFAULTS).is_some() {
        return false;
    }
    let path = if cfg!(target_os = "macos") {
        PathBuf::from("/Library/Application Support/GeminiCli/system-defaults.json")
    } else if cfg!(windows) {
        let Some(program_data) = std::env::var_os("ProgramData") else {
            return false;
        };
        PathBuf::from(program_data).join("gemini-cli/system-defaults.json")
    } else {
        PathBuf::from("/etc/gemini-cli/system-defaults.json")
    };
    path.symlink_metadata().is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
}

fn codex_launch_args(
    path: &Path,
    url: Option<&str>,
    browser_servers: &[McpSpec],
) -> Result<Vec<String>, String> {
    let existing = read_optional_text(path)?;
    let root: Value = toml::from_str(&existing).map_err(|_| "invalid Codex config.toml".to_string())?;
    let has_server = |name: &str| root.get("mcp_servers").and_then(|servers| servers.get(name)).is_some();
    if url.is_some() && has_server(SERVER_NAME) {
        return Err("refusing to override a user-configured Codex MCP server named desk".into());
    }
    let mut args = Vec::new();
    if let Some(url) = url {
        args.extend([
            "--config".into(),
            format!(
                "mcp_servers.{SERVER_NAME}={{ url = {}, bearer_token_env_var = \"DESK_MCP_TOKEN\" }}",
                json!(url)
            ),
        ]);
    }
    for server in browser_servers {
        // Never replace an entry the user already controls. In particular,
        // keep allow/deny or disabled settings in the existing configuration.
        if has_server(&server.name) {
            continue;
        }
        let name = &server.name;
        if !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
            continue;
        }
        let (Some(command), Some(argv)) = (server.config["command"].as_str(), server.config["args"].as_array()) else {
            continue;
        };
        args.extend([
            "--config".into(),
            format!(
                "mcp_servers.{name}={{ command = {}, args = {}, env_vars = [\"DESK_SUPPORT_DIR\"] }}",
                json!(command), json!(argv)
            ),
        ]);
    }
    Ok(args)
}

fn gemini_tile_settings(url: Option<&str>, browser_servers: &[McpSpec]) -> Result<Value, String> {
    let mut specs = browser_servers.to_vec();
    if let Some(url) = url {
        specs.push(mcp_spec_for_url(url));
    }
    Ok(json!({ "mcpServers": claude_import::try_to_gemini_json(&specs)? }))
}

/// Full MCP tool list with JSON Schemas (returned by `tools/list`).
pub fn tool_definitions() -> Value {
    json!([
        {
            "name": "list_projects",
            "description": "List projects discovered by Desk (read-only, no approval needed).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "includeWorktrees": { "type": "boolean", "description": "Include linked git worktrees (default true)." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "list_sessions",
            "description": "List active terminal sessions managed by Desk (read-only, no approval needed).",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "list_bots",
            "description": "List configured bots and automations (read-only, no approval needed).",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "list_workflows",
            "description": "List saved multi-agent workflows and their run state (read-only, no approval needed).",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "account_limits",
            "description": "Read agent account rate-limit windows from local files (read-only, no approval needed).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "agents": {
                        "type": "array",
                        "items": { "type": "string", "enum": ["claude", "codex", "gemini"] },
                        "description": "Optional agent filter; defaults to all supported agents."
                    }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "ci_status",
            "description": "Read GitHub PR CI checks via Desk's existing review::pr_checks (`gh pr checks`) for a known project (on-demand, read-only, no approval needed).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectPath": { "type": "string", "description": "Absolute path to a known project; defaults to the calling session's project." },
                    "pr": { "type": "integer", "minimum": 1, "description": "Optional PR number; defaults to the current branch's PR." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "read_plan",
            "description": "Read persisted plan items stored by Desk in plan.json (read-only, no approval needed).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectPath": { "type": "string", "description": "Optional absolute path of a known project to filter by." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "create_bot",
            "description": "Create a new bot/automation in Desk (requires owner approval; always created in safe 'ask' permission mode).",
            "inputSchema": {
                "type": "object",
                "required": ["name", "prompt", "projectPath"],
                "properties": {
                    "name": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "prompt": { "type": "string", "minLength": 1, "maxLength": 8000 },
                    "projectPath": { "type": "string", "description": "Absolute path to a known project." },
                    "agent": { "type": "string", "enum": ["claude", "codex", "gemini"], "default": "claude" },
                    "avatar": { "type": "string", "maxLength": 40 },
                    "triggers": { "type": "array", "items": { "type": "object" }, "description": "Bot triggers matching Desk BotTrigger schema." },
                    "replies": { "type": "array", "items": { "type": "string", "enum": ["inApp", "notification", "phonePush"] } },
                    "dailyLimit": { "type": ["integer", "null"], "minimum": 1, "description": "Optional bot run limit per day." },
                    "paused": { "type": "boolean", "default": false }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "update_bot",
            "description": "Update an existing bot's name, prompt, agent, triggers, replies, daily run limit, or paused state (requires owner approval; never changes permissions).",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string", "minLength": 1 },
                    "name": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "prompt": { "type": "string", "minLength": 1, "maxLength": 8000 },
                    "projectPath": { "type": "string" },
                    "agent": { "type": "string", "enum": ["claude", "codex", "gemini"] },
                    "avatar": { "type": "string", "maxLength": 40 },
                    "triggers": { "type": "array", "items": { "type": "object" } },
                    "replies": { "type": "array", "items": { "type": "string", "enum": ["inApp", "notification", "phonePush"] } },
                    "dailyLimit": { "type": ["integer", "null"], "minimum": 1 },
                    "paused": { "type": "boolean" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "run_workflow",
            "description": "Start a saved multi-agent workflow by id (requires owner approval).",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "string", "minLength": 1, "maxLength": 64 }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "open_session",
            "description": "Open a new terminal session for an installed agent in a known project (requires owner approval; never runs installers or arbitrary commands).",
            "inputSchema": {
                "type": "object",
                "required": ["projectPath"],
                "properties": {
                    "projectPath": { "type": "string", "description": "Absolute path to a known project." },
                    "agent": { "type": "string", "default": "claude" },
                    "instance": { "type": "integer", "minimum": 0, "maximum": 64, "default": 1 },
                    "account": { "type": "string" },
                    "resume": { "type": "string", "description": "Optional Claude conversation id to resume." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "create_worktree",
            "description": "Create an isolated git worktree branch wf/<group>/<name> via orchestrator::create_worktree (requires owner approval).",
            "inputSchema": {
                "type": "object",
                "required": ["projectPath", "name"],
                "properties": {
                    "projectPath": { "type": "string", "description": "Absolute path to a known git project." },
                    "name": { "type": "string", "minLength": 1, "maxLength": 64, "description": "Worktree id (alphanumeric, -, _)." },
                    "group": { "type": "string", "minLength": 1, "maxLength": 64, "default": "mcp" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "add_plan_item",
            "description": "Add a task item to Desk's persisted plan.json for a known project (requires owner approval).",
            "inputSchema": {
                "type": "object",
                "required": ["projectPath", "title"],
                "properties": {
                    "projectPath": { "type": "string", "description": "Absolute path to a known project." },
                    "title": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "notes": { "type": "string", "maxLength": 2000, "default": "" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "notify_owner",
            "description": "Show a desktop notification to the owner (requires owner approval).",
            "inputSchema": {
                "type": "object",
                "required": ["title", "body"],
                "properties": {
                    "title": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "body": { "type": "string", "minLength": 1, "maxLength": 1000 }
                },
                "additionalProperties": false
            }
        }
    ])
}

// ── Engine implementation ───────────────────────────────────────────────────

impl McpEngine {
    pub fn new(
        support_dir: PathBuf,
        host: Arc<dyn McpHost>,
        enabled: bool,
        daily_limit: u32,
    ) -> Arc<Self> {
        Self::with_timeout(
            support_dir,
            host,
            enabled,
            daily_limit,
            Duration::from_secs(APPROVAL_TIMEOUT_SECS),
        )
    }

    pub fn with_timeout(
        support_dir: PathBuf,
        host: Arc<dyn McpHost>,
        enabled: bool,
        daily_limit: u32,
        approval_timeout: Duration,
    ) -> Arc<Self> {
        let state = load_state(&support_dir);
        Arc::new(Self {
            support_dir,
            host,
            approval_timeout,
            inner: Mutex::new(EngineInner {
                enabled,
                daily_limit: daily_limit.min(MAX_DAILY_LIMIT),
                port: None,
                error: None,
                sessions: HashMap::new(),
                pending: HashMap::new(),
                state,
            }),
            fs_lock: Mutex::new(()),
            shutdown_tx: Mutex::new(None),
            seq: AtomicU64::new(1),
            stopped: AtomicBool::new(false),
        })
    }

    pub fn endpoint_url(&self) -> Option<String> {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.port.map(|p| format!("http://127.0.0.1:{p}{MCP_PATH}"))
    }

    pub fn bound_port(&self) -> Option<u16> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).port
    }

    pub fn status(&self) -> McpStatus {
        let day = today_key();
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut today_counts = BTreeMap::new();
        for (agent, days) in &g.state.daily_counts {
            if let Some(&n) = days.get(&day)
                && n > 0
            {
                today_counts.insert(agent.clone(), n);
            }
        }
        McpStatus {
            enabled: g.enabled,
            daily_limit: g.daily_limit,
            running: g.enabled && g.port.is_some() && !self.stopped.load(Ordering::Relaxed),
            port: g.port,
            active_sessions: g.sessions.values().filter(|s| !s.token.is_empty()).count(),
            today_counts,
            read_counts: g.state.read_counts.clone(),
            error: g.error.clone(),
        }
    }

    pub fn action_log(&self, limit: usize) -> Vec<ActionLogEntry> {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.state
            .action_log
            .iter()
            .rev()
            .take(limit.clamp(1, MAX_LOG_ENTRIES))
            .cloned()
            .collect()
    }

    pub fn plan_items(&self, project_path: Option<&str>) -> Vec<PlanItem> {
        let items = load_plan_items(&self.support_dir);
        let Some(filter) = project_path.map(str::trim).filter(|s| !s.is_empty()) else {
            return items;
        };
        let norm_filter = orchestrator::normalize_project(filter).unwrap_or_else(|_| filter.into());
        items
            .into_iter()
            .filter(|i| {
                let norm = orchestrator::normalize_project(&i.project_path)
                    .unwrap_or_else(|_| i.project_path.clone());
                norm == norm_filter
            })
            .collect()
    }

    pub fn pending_approvals(&self) -> Vec<PendingApproval> {
        let mut list: Vec<PendingApproval> = self
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending
            .values()
            .map(|p| p.info.clone())
            .collect();
        list.sort_by_key(|p| p.ts);
        list
    }

    /// Pending MCP approvals adapted to `remote::PermissionRequest` so paired
    /// phones can view and answer them via the existing `ListPermissions` /
    /// `AnswerPermission` protocol.
    pub fn pending_as_remote_permissions(&self) -> Vec<PermissionRequest> {
        self.pending_approvals()
            .into_iter()
            .map(|p| PermissionRequest {
                id: p.id,
                slug: p.session_slug.clone(),
                message: Some(format!("{} ({}) → desk.{}", p.agent, p.session_slug, p.tool)),
                tool: Some(format!("desk.{}", p.tool)),
                input: Some(p.summary),
                input_truncated: p.input_truncated,
                ts: p.ts,
            })
            .collect()
    }

    pub fn answer_approval(&self, id: &str, allow: bool, decided_by: &str) -> Result<(), String> {
        if self.host.is_locked() {
            return Err("desk is locked".into());
        }
        let (tx, remaining) = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(entry) = g.pending.get(id) else {
                return Err("no such pending MCP approval".into());
            };
            if allow && decided_by == "phone" && entry.info.input_truncated {
                return Err(
                    "the request is not shown in full; approve it on the computer".into(),
                );
            }
            let entry = g.pending.remove(id).unwrap();
            let remaining = sorted_pending(&g.pending);
            (entry.tx, remaining)
        };
        let send_res = tx.send(ApprovalDecision {
            allow,
            decided_by: decided_by.to_string(),
        });
        self.host.on_approvals_changed(remaining);
        send_res.map_err(|_| "the request ended before the answer arrived".into())
    }

    pub fn set_config(&self, enabled: bool, daily_limit: u32) {
        let clamped = daily_limit.min(MAX_DAILY_LIMIT);
        let disable_now = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let was = g.enabled;
            g.enabled = enabled;
            g.daily_limit = clamped;
            was && !enabled
        };
        if disable_now {
            self.unregister_all_sessions();
        }
    }

    /// Bind strictly to `127.0.0.1:0` and return the listener ready to serve.
    /// Binding synchronously in setup ensures the port is known before any
    /// autostart session launches.
    pub fn bind_loopback(&self) -> Result<(StdTcpListener, u16), String> {
        let listener =
            StdTcpListener::bind("127.0.0.1:0").map_err(|e| format!("mcp bind failed: {e}"))?;
        let addr: SocketAddr = listener
            .local_addr()
            .map_err(|e| format!("mcp local_addr failed: {e}"))?;
        if !addr.ip().is_loopback() {
            return Err("mcp server refused to bind on a non-loopback interface".into());
        }
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("mcp set_nonblocking failed: {e}"))?;
        let port = addr.port();
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.port = Some(port);
        g.error = None;
        Ok((listener, port))
    }

    pub fn record_bind_error(&self, err: String) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.port = None;
        g.error = Some(err);
    }

    /// Run the async HTTP/1.1 MCP accept loop on a previously bound loopback listener.
    pub async fn serve(self: Arc<Self>, std_listener: StdTcpListener) -> Result<(), String> {
        let listener = TcpListener::from_std(std_listener)
            .map_err(|e| format!("mcp listener conversion failed: {e}"))?;
        let (tx, mut rx) = watch::channel(false);
        *self.shutdown_tx.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
        if self.stopped.load(Ordering::SeqCst) {
            return Ok(());
        }

        loop {
            tokio::select! {
                _ = rx.changed() => {
                    if *rx.borrow() {
                        break;
                    }
                }
                accepted = listener.accept() => {
                    let Ok((stream, peer)) = accepted else {
                        continue;
                    };
                    if !peer.ip().is_loopback() {
                        drop(stream);
                        continue;
                    }
                    let engine = self.clone();
                    tokio::spawn(async move {
                        let _ = handle_connection(engine, stream).await;
                    });
                }
            }
        }
        Ok(())
    }

    /// Remove stale MCP session files and managed config entries left by a crash.
    pub fn cleanup_stale_files(&self) {
        let _guard = self.fs_lock.lock().unwrap_or_else(|e| e.into_inner());
        let manifest = load_manifest(&self.support_dir);
        for file in &manifest.claude_files {
            let _ = std::fs::remove_file(file);
        }
        for file in &manifest.codex_files {
            let _ = remove_codex_config_entry(Path::new(file));
        }
        for file in &manifest.gemini_files {
            let _ = remove_gemini_config_entry(Path::new(file));
        }
        let dir = sessions_dir(&self.support_dir);
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for e in entries.flatten() {
                if e.path().extension().is_some_and(|x| x == "json") {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
        let _ = save_manifest(&self.support_dir, &LocalMcpManifest::default());
    }

    #[cfg(test)]
    fn register_session(
        &self,
        slug: &str,
        agent: &str,
        project_path: &str,
        home: &Path,
        account_env: &[(String, String)],
    ) -> Result<Option<SessionRegistration>, String> {
        self.register_tile_session(slug, agent, project_path, home, account_env, &[])
    }

    /// The CLI loads these servers only for this process. No new entry is
    /// written to the agent's real config, even if Desk crashes or is removed.
    pub(crate) fn register_tile_session(
        &self,
        slug: &str,
        agent: &str,
        project_path: &str,
        home: &Path,
        account_env: &[(String, String)],
        browser_servers: &[McpSpec],
    ) -> Result<Option<SessionRegistration>, String> {
        if !REGISTERED_AGENTS.contains(&agent)
            || !safe_filename(slug)
            || self.stopped.load(Ordering::SeqCst)
        {
            return Ok(None);
        }
        let _guard = self.fs_lock.lock().unwrap_or_else(|e| e.into_inner());
        if self.stopped.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let url = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.port.filter(|_| g.enabled).map(|p| format!("http://127.0.0.1:{p}{MCP_PATH}"))
        };
        if url.is_none() && browser_servers.is_empty() {
            return Ok(None);
        }

        let mut env = Vec::new();
        if !browser_servers.is_empty() {
            env.push(("DESK_SUPPORT_DIR", self.support_dir.display().to_string()));
        }
        let mut args = Vec::new();
        let mut config_path = None;
        match agent {
            "claude" => {
                let mut config = url.as_deref().map_or_else(
                    || json!({ "mcpServers": {} }),
                    claude_mcp_json,
                );
                for server in browser_servers {
                    config["mcpServers"][&server.name] = server.config.clone();
                }
                let path = sessions_dir(&self.support_dir).join(format!("{slug}.json"));
                write_json(&path, &config)?;
                config_path = Some(path);
            }
            "codex" => {
                args = codex_launch_args(&codex_account_config(home, account_env), url.as_deref(), browser_servers)?;
                if args.is_empty() {
                    return Ok(None);
                }
            }
            "gemini" if can_use_gemini_defaults() => {
                let config = gemini_tile_settings(url.as_deref(), browser_servers)?;
                let path = sessions_dir(&self.support_dir).join(format!("{slug}.json"));
                write_json(&path, &config)?;
                env.push((GEMINI_DEFAULTS, path.display().to_string()));
                config_path = Some(path);
            }
            _ => return Ok(None),
        }

        let token = if let Some(url) = url {
            let token = generate_token();
            env.extend([
                ("DESK_MCP_URL", url),
                ("DESK_MCP_TOKEN", token.clone()),
                ("DESK_MCP_AUTH", format!("Bearer {token}")),
            ]);
            token
        } else {
            String::new() // Browser options alone grant no access to the Desk API.
        };
        let claude_config = if agent == "claude" { config_path.clone() } else { None };
        let active = ActiveSession {
            slug: slug.to_string(),
            agent: agent.to_string(),
            project_path: project_path.to_string(),
            token,
            config_path,
            registered_ms: now_ms(),
        };
        self.activate_session(active);
        Ok(Some(SessionRegistration { env, claude_config, args }))
    }

    /// Revoke the session's token and delete only its Desk-owned settings.
    pub fn unregister_session(&self, slug: &str) {
        let (removed, cancelled, pending) = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let removed = g.sessions.remove(slug);
            let cancelled = take_session_approvals(&mut g, slug);
            let pending = sorted_pending(&g.pending);
            (removed, cancelled, pending)
        };
        // Revoke authority and its queued consent before any filesystem
        // cleanup can block.
        self.deny_cancelled_approvals(cancelled, pending);
        let _guard = self.fs_lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(config) = removed.and_then(|session| session.config_path) {
            let _ = std::fs::remove_file(config);
        }
    }

    fn activate_session(&self, active: ActiveSession) {
        let (cancelled, pending) = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let cancelled = take_session_approvals(&mut g, &active.slug);
            g.sessions.insert(active.slug.clone(), active);
            (cancelled, sorted_pending(&g.pending))
        };
        self.deny_cancelled_approvals(cancelled, pending);
    }

    fn deny_cancelled_approvals(
        &self,
        cancelled: Vec<mpsc::Sender<ApprovalDecision>>,
        pending: Vec<PendingApproval>,
    ) {
        for tx in cancelled {
            let _ = tx.send(ApprovalDecision { allow: false, decided_by: "system".into() });
        }
        self.host.on_approvals_changed(pending);
    }

    fn check_session(&self, session: &ActiveSession) -> Result<(), String> {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        check_session_registration(&g, session)
    }

    /// Revoke all sessions whose slug is no longer in `live_slugs` (skipping
    /// brand-new sessions within `STALE_REAP_GRACE_MS`).
    pub fn reconcile_live_sessions(&self, live_slugs: &BTreeSet<String>) {
        let now = now_ms();
        let stale: Vec<String> = self
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .sessions
            .values()
            .filter(|s| {
                now.saturating_sub(s.registered_ms) > STALE_REAP_GRACE_MS
                    && !live_slugs.contains(&s.slug)
            })
            .map(|s| s.slug.clone())
            .collect();
        for slug in stale {
            self.unregister_session(&slug);
        }
    }

    /// Revoke every session token and remove all Desk local MCP config entries.
    pub fn unregister_all_sessions(&self) {
        {
            let _guard = self.fs_lock.lock().unwrap_or_else(|e| e.into_inner());
            let drained: Vec<ActiveSession> = {
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.sessions.drain().map(|(_, s)| s).collect()
            };
            for cfg in drained.into_iter().filter_map(|sess| sess.config_path) {
                let _ = std::fs::remove_file(cfg);
            }
        }
        // Fail closed on any in-flight approvals when MCP is disabled/shut down.
        let pending_txs: Vec<mpsc::Sender<ApprovalDecision>> = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.pending.drain().map(|(_, p)| p.tx).collect()
        };
        for tx in pending_txs {
            let _ = tx.send(ApprovalDecision {
                allow: false,
                decided_by: "system".into(),
            });
        }
        self.host.on_approvals_changed(Vec::new());
    }

    pub fn shutdown(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Some(tx) = self
            .shutdown_tx
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = tx.send(true);
        }
        self.unregister_all_sessions();
    }

    fn authenticate(&self, auth_header: Option<&str>) -> Option<ActiveSession> {
        let header = auth_header?.trim();
        let (scheme, token) = header.split_once(' ')?;
        if !scheme.eq_ignore_ascii_case("bearer") {
            return None;
        }
        let token = token.trim();
        if token.is_empty() {
            return None;
        }
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !g.enabled || self.stopped.load(Ordering::Relaxed) {
            return None;
        }
        g.sessions
            .values()
            .find(|s| constant_time_eq(s.token.as_bytes(), token.as_bytes()))
            .cloned()
    }

    fn increment_read_count(&self, agent: &str) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let entry = g.state.read_counts.entry(agent.to_string()).or_insert(0);
        *entry = entry.saturating_add(1);
        let _ = save_state(&self.support_dir, &g.state);
    }

    /// Atomically reserve one daily write slot for `agent`. Returns `Err` once
    /// the configured daily limit is reached.
    fn reserve_write_slot(&self, agent: &str) -> Result<(), (u32, u32)> {
        let day = today_key();
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let limit = g.daily_limit;
        let current = g
            .state
            .daily_counts
            .get(agent)
            .and_then(|d| d.get(&day))
            .copied()
            .unwrap_or(0);
        if current >= limit {
            return Err((current, limit));
        }
        let by_day = g.state.daily_counts.entry(agent.to_string()).or_default();
        let count = by_day.entry(day.clone()).or_insert(0);
        *count = count.saturating_add(1);
        while by_day.len() > MAX_DAILY_COUNT_DAYS
            && by_day.keys().next().is_some_and(|k| k < &day)
        {
            by_day.pop_first();
        }
        let _ = save_state(&self.support_dir, &g.state);
        Ok(())
    }

    fn log_action(
        &self,
        session: &ActiveSession,
        tool: &str,
        args: &Value,
        decision: ActionDecision,
        decided_by: Option<&str>,
        ok: bool,
        result: &str,
    ) {
        let id = format!(
            "mcp-log-{:x}-{}",
            now_ms(),
            self.seq.fetch_add(1, Ordering::Relaxed)
        );
        let entry = ActionLogEntry {
            id,
            agent: session.agent.clone(),
            session: session.slug.clone(),
            tool: tool.to_string(),
            args_summary: summarize_args(args, Some(&session.token)),
            decision,
            decided_by: decided_by.map(str::to_string),
            ts_ms: now_ms(),
            ok,
            result: clip_chars(&redact_text(result, Some(&session.token)), MAX_SUMMARY_CHARS).0,
        };
        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.state.action_log.push(entry.clone());
            let extra = g.state.action_log.len().saturating_sub(MAX_LOG_ENTRIES);
            if extra > 0 {
                g.state.action_log.drain(..extra);
            }
            let _ = save_state(&self.support_dir, &g.state);
        }
        self.host.on_action_logged(entry);
    }

    fn wait_for_approval(
        &self,
        session: &ActiveSession,
        tool: &str,
        title: String,
        details: String,
    ) -> Result<ApprovalDecision, String> {
        let id = format!("mcp-{:016x}", rand::random::<u64>());
        let ts = now_secs();
        let expires_at = ts + self.approval_timeout.as_secs();
        let (summary, input_truncated) = clip_chars(&details, MAX_DETAIL_CHARS);
        let info = PendingApproval {
            id: id.clone(),
            agent: session.agent.clone(),
            session_slug: session.slug.clone(),
            tool: tool.to_string(),
            title,
            summary,
            details,
            input_truncated,
            ts,
            expires_at,
        };
        let (tx, rx) = mpsc::channel();
        let list = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            // The authenticated request may have waited while its tile closed.
            check_session_registration(&g, session)?;
            g.pending.insert(id.clone(), PendingEntry { info, tx });
            sorted_pending(&g.pending)
        };
        self.host.on_approvals_changed(list);

        match rx.recv_timeout(self.approval_timeout) {
            Ok(decision) => Ok(decision),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let remaining = {
                    let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                    let _ = g.pending.remove(&id);
                    sorted_pending(&g.pending)
                };
                self.host.on_approvals_changed(remaining);
                // If an answer raced in right as the timeout fired, honor it.
                if let Ok(decision) = rx.try_recv() {
                    Ok(decision)
                } else {
                    Err(format!(
                        "Approval timed out after {}s; action desk.{tool} was not executed.",
                        self.approval_timeout.as_secs()
                    ))
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err("Approval channel closed; action was not executed.".into())
            }
        }
    }

    /// Execute one authenticated MCP `tools/call` invocation (blocking).
    fn call_tool_blocking(
        &self,
        session: &ActiveSession,
        tool: &str,
        args: &Value,
    ) -> Result<Value, String> {
        self.check_session(session)?;
        if let Err(reason) = check_hard_limits(tool, args) {
            self.log_action(
                session,
                tool,
                args,
                ActionDecision::Blocked,
                None,
                false,
                &reason,
            );
            return Err(reason);
        }

        if READ_TOOLS.contains(&tool) {
            self.increment_read_count(&session.agent);
            return self.exec_read_tool(session, tool, args);
        }

        // Write tool: validate & prepare description before reserving a limit slot or bothering owner.
        let prepared = match self.prepare_write_tool(session, tool, args) {
            Ok(p) => p,
            Err(err) => {
                self.log_action(
                    session,
                    tool,
                    args,
                    ActionDecision::Blocked,
                    None,
                    false,
                    &err,
                );
                return Err(err);
            }
        };

        if let Err((count, limit)) = self.reserve_write_slot(&session.agent) {
            let msg = format!(
                "Daily write limit reached for agent '{}' ({count}/{limit}). Refusing desk.{tool}.",
                session.agent
            );
            self.log_action(
                session,
                tool,
                args,
                ActionDecision::LimitExceeded,
                None,
                false,
                &msg,
            );
            return Err(msg);
        }

        let decision = match self.wait_for_approval(
            session,
            tool,
            prepared.title,
            prepared.details,
        ) {
            Ok(d) => d,
            Err(timeout_msg) => {
                self.log_action(
                    session,
                    tool,
                    args,
                    ActionDecision::Timeout,
                    None,
                    false,
                    &timeout_msg,
                );
                return Err(timeout_msg);
            }
        };

        if !decision.allow {
            let msg = format!(
                "Owner denied desk.{tool} (via {}); action was not executed.",
                decision.decided_by
            );
            self.log_action(
                session,
                tool,
                args,
                ActionDecision::Denied,
                Some(&decision.decided_by),
                false,
                &msg,
            );
            return Err(msg);
        }

        // Re-check execution boundaries after waiting for approval.
        if let Err(msg) = self.check_session(session) {
            self.log_action(
                session,
                tool,
                args,
                ActionDecision::Denied,
                Some("system"),
                false,
                &msg,
            );
            return Err(msg);
        }
        if self.host.is_locked() {
            let msg = "Desk is locked; action aborted.".to_string();
            self.log_action(
                session,
                tool,
                args,
                ActionDecision::Denied,
                Some("lock"),
                false,
                &msg,
            );
            return Err(msg);
        }

        match self.exec_write_tool(session, prepared.action) {
            Ok((val, summary)) => {
                self.log_action(
                    session,
                    tool,
                    args,
                    ActionDecision::Approved,
                    Some(&decision.decided_by),
                    true,
                    &summary,
                );
                Ok(val)
            }
            Err(err) => {
                self.log_action(
                    session,
                    tool,
                    args,
                    ActionDecision::Approved,
                    Some(&decision.decided_by),
                    false,
                    &err,
                );
                Err(err)
            }
        }
    }

    fn exec_read_tool(
        &self,
        session: &ActiveSession,
        tool: &str,
        args: &Value,
    ) -> Result<Value, String> {
        match tool {
            "list_projects" => {
                let include_worktrees = args
                    .get("includeWorktrees")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let projects: Vec<Project> = self
                    .host
                    .list_projects()
                    .into_iter()
                    .filter(|p| include_worktrees || p.worktree_of.is_none())
                    .collect();
                serde_json::to_value(projects).map_err(|e| e.to_string())
            }
            "list_sessions" => {
                serde_json::to_value(self.host.list_sessions()).map_err(|e| e.to_string())
            }
            "list_bots" => {
                let mut bots = self.host.list_bots();
                for bot in &mut bots {
                    bot.spec.prompt = automations::redact(&bot.spec.prompt);
                }
                serde_json::to_value(bots).map_err(|e| e.to_string())
            }
            "list_workflows" => {
                serde_json::to_value(self.host.list_workflows()).map_err(|e| e.to_string())
            }
            "account_limits" => {
                let agents: Vec<String> = match args.get("agents").and_then(Value::as_array) {
                    Some(arr) => arr
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect(),
                    None => REGISTERED_AGENTS.iter().map(|s| (*s).to_string()).collect(),
                };
                serde_json::to_value(self.host.account_limits(&agents)).map_err(|e| e.to_string())
            }
            "ci_status" => {
                let raw_path = args
                    .get("projectPath")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| session.project_path.clone());
                let canon = self.resolve_known_project(&raw_path)?;
                let pr = args.get("pr").and_then(Value::as_u64);
                let checks = self.host.ci_status(&canon, pr)?;
                serde_json::to_value(checks).map_err(|e| e.to_string())
            }
            "read_plan" => {
                let filter = match args.get("projectPath").and_then(Value::as_str) {
                    Some(p) if !p.trim().is_empty() => Some(self.resolve_known_project(p)?),
                    _ => None,
                };
                serde_json::to_value(self.plan_items(filter.as_deref()))
                    .map_err(|e| e.to_string())
            }
            _ => Err(format!("unknown read tool: {tool}")),
        }
    }

    fn resolve_known_project(&self, raw: &str) -> Result<String, String> {
        let norm = orchestrator::normalize_project(raw.trim())?;
        if !self.host.is_known_project(&norm) {
            return Err(format!("project is not one of Desk's known projects: {norm}"));
        }
        Ok(norm)
    }

    fn prepare_write_tool(
        &self,
        session: &ActiveSession,
        tool: &str,
        args: &Value,
    ) -> Result<PreparedWrite, String> {
        let obj = args
            .as_object()
            .ok_or_else(|| "tool arguments must be a JSON object".to_string())?;
        match tool {
            "create_bot" => {
                reject_unknown_keys(
                    obj,
                    &[
                        "name",
                        "prompt",
                        "projectPath",
                        "agent",
                        "avatar",
                        "triggers",
                        "replies",
                        "dailyLimit",
                        "paused",
                    ],
                )?;
                let name = required_str(obj, "name", 120)?;
                let prompt = required_str(obj, "prompt", 8000)?;
                let project_path = self.resolve_known_project(&required_str(obj, "projectPath", 1024)?)?;
                let agent = optional_str(obj, "agent", 40)?
                    .unwrap_or_else(|| "claude".to_string());
                if !REGISTERED_AGENTS.contains(&agent.as_str()) {
                    return Err(format!("unsupported bot agent: {agent}"));
                }
                let avatar = optional_str(obj, "avatar", 40)?
                    .unwrap_or_else(|| "#7c9cff".to_string());
                let triggers: Vec<Trigger> = match obj.get("triggers") {
                    Some(v) => serde_json::from_value(v.clone())
                        .map_err(|e| format!("invalid triggers: {e}"))?,
                    None => vec![Trigger::Manual],
                };
                let replies: Vec<Reply> = match obj.get("replies") {
                    Some(v) => serde_json::from_value(v.clone())
                        .map_err(|e| format!("invalid replies: {e}"))?,
                    None => vec![Reply::InApp],
                };
                let daily_limit = match obj.get("dailyLimit") {
                    Some(Value::Null) | None => None,
                    Some(v) => {
                        let n = v
                            .as_u64()
                            .ok_or("dailyLimit must be a positive integer or null")?;
                        Some(u32::try_from(n).map_err(|_| "dailyLimit out of range")?)
                    }
                };
                let paused = obj
                    .get("paused")
                    .map(|v| v.as_bool().ok_or("paused must be a boolean"))
                    .transpose()?
                    .unwrap_or(false);
                // Hard limit: bots created via MCP always start in safe `ask` mode with no allowedTools.
                let spec = BotSpec {
                    name: name.clone(),
                    avatar,
                    prompt: prompt.clone(),
                    host: "local".into(),
                    agent: agent.clone(),
                    project_path: project_path.clone(),
                    triggers,
                    permissions: Permissions {
                        mode: PermissionMode::Ask,
                        allowed_tools: Vec::new(),
                    },
                    replies,
                    daily_limit,
                    paused,
                };
                automations::validate_spec(&spec)?;
                let details = format!(
                    "Create bot: {name}\nagent: {agent}\nproject: {project_path}\npermissions: ask (locked)\npaused: {paused}\ndailyLimit: {}\ntriggers: {}\nprompt: {}",
                    daily_limit.map_or("unlimited".into(), |n| n.to_string()),
                    serde_json::to_string(&spec.triggers).unwrap_or_default(),
                    redact_text(&prompt, Some(&session.token)),
                );
                Ok(PreparedWrite {
                    title: format!("{} ({}) → create_bot", session.agent, session.slug),
                    details,
                    action: WriteAction::CreateBot(spec),
                })
            }
            "update_bot" => {
                reject_unknown_keys(
                    obj,
                    &[
                        "id",
                        "name",
                        "prompt",
                        "projectPath",
                        "agent",
                        "avatar",
                        "triggers",
                        "replies",
                        "dailyLimit",
                        "paused",
                    ],
                )?;
                let id = required_str(obj, "id", 120)?;
                let existing = self
                    .host
                    .bot_by_id(&id)
                    .ok_or_else(|| format!("unknown bot: {id}"))?;
                let name = optional_str(obj, "name", 120)?;
                let prompt = optional_str(obj, "prompt", 8000)?;
                let project_path = match optional_str(obj, "projectPath", 1024)? {
                    Some(p) => Some(self.resolve_known_project(&p)?),
                    None => None,
                };
                let agent = optional_str(obj, "agent", 40)?;
                if let Some(a) = &agent
                    && !REGISTERED_AGENTS.contains(&a.as_str())
                {
                    return Err(format!("unsupported bot agent: {a}"));
                }
                let avatar = optional_str(obj, "avatar", 40)?;
                let triggers = match obj.get("triggers") {
                    Some(v) => Some(
                        serde_json::from_value(v.clone())
                            .map_err(|e| format!("invalid triggers: {e}"))?,
                    ),
                    None => None,
                };
                let replies = match obj.get("replies") {
                    Some(v) => Some(
                        serde_json::from_value(v.clone())
                            .map_err(|e| format!("invalid replies: {e}"))?,
                    ),
                    None => None,
                };
                let daily_limit = match obj.get("dailyLimit") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(v) => {
                        let n = v
                            .as_u64()
                            .ok_or("dailyLimit must be a positive integer or null")?;
                        Some(Some(u32::try_from(n).map_err(|_| "dailyLimit out of range")?))
                    }
                };
                let paused = obj
                    .get("paused")
                    .map(|v| v.as_bool().ok_or("paused must be a boolean"))
                    .transpose()?;
                let patch = BotPatch {
                    name,
                    avatar,
                    prompt,
                    agent,
                    project_path,
                    triggers,
                    replies,
                    daily_limit,
                    paused,
                };
                let preview = apply_bot_patch(&existing.spec, &patch);
                automations::validate_spec(&preview)?;
                let mut changes = Vec::new();
                if preview.name != existing.spec.name {
                    changes.push(format!("name: {:?} -> {:?}", existing.spec.name, preview.name));
                }
                if preview.agent != existing.spec.agent {
                    changes.push(format!("agent: {} -> {}", existing.spec.agent, preview.agent));
                }
                if preview.project_path != existing.spec.project_path {
                    changes.push(format!(
                        "project: {} -> {}",
                        existing.spec.project_path, preview.project_path
                    ));
                }
                if preview.paused != existing.spec.paused {
                    changes.push(format!("paused: {} -> {}", existing.spec.paused, preview.paused));
                }
                if preview.daily_limit != existing.spec.daily_limit {
                    changes.push(format!(
                        "dailyLimit: {:?} -> {:?}",
                        existing.spec.daily_limit, preview.daily_limit
                    ));
                }
                if preview.triggers != existing.spec.triggers {
                    changes.push(format!(
                        "triggers: {}",
                        serde_json::to_string(&preview.triggers).unwrap_or_default()
                    ));
                }
                if preview.replies != existing.spec.replies {
                    changes.push(format!(
                        "replies: {}",
                        serde_json::to_string(&preview.replies).unwrap_or_default()
                    ));
                }
                if preview.avatar != existing.spec.avatar {
                    changes.push(format!("avatar: {} -> {}", existing.spec.avatar, preview.avatar));
                }
                if preview.prompt != existing.spec.prompt {
                    changes.push(format!(
                        "prompt: {}",
                        redact_text(&preview.prompt, Some(&session.token))
                    ));
                }
                if changes.is_empty() {
                    return Err("update_bot specifies no changes".into());
                }
                let details = format!(
                    "Update bot {} ({})\npermissions: unchanged\n{}",
                    existing.spec.name,
                    id,
                    changes.join("\n")
                );
                Ok(PreparedWrite {
                    title: format!("{} ({}) → update_bot", session.agent, session.slug),
                    details,
                    action: WriteAction::UpdateBot { id, patch },
                })
            }
            "run_workflow" => {
                reject_unknown_keys(obj, &["id"])?;
                let id = required_str(obj, "id", 64)?;
                if !orchestrator::safe_id(&id) {
                    return Err(format!("invalid workflow id: {id}"));
                }
                let wf = self.host.workflow_summary(&id)?;
                if wf.run_state == "running" {
                    return Err(format!("workflow {id} is already running"));
                }
                let nodes_desc = wf
                    .nodes
                    .iter()
                    .map(|n| format!("  - {} ({}, {})", n.role, n.agent, n.mode))
                    .collect::<Vec<_>>()
                    .join("\n");
                let details = format!(
                    "Run workflow: {} ({})\nproject: {}\ncurrent state: {}\nnodes:\n{nodes_desc}",
                    wf.name, wf.id, wf.project_path, wf.run_state
                );
                Ok(PreparedWrite {
                    title: format!("{} ({}) → run_workflow", session.agent, session.slug),
                    details,
                    action: WriteAction::RunWorkflow { id },
                })
            }
            "open_session" => {
                reject_unknown_keys(obj, &["projectPath", "agent", "instance", "account", "resume"])?;
                let project_path = self.resolve_known_project(&required_str(obj, "projectPath", 1024)?)?;
                let agent = optional_str(obj, "agent", 40)?
                    .unwrap_or_else(|| "claude".to_string());
                // Hard limit: never launch an uninstalled agent (which would trigger its installer).
                if !self.host.is_agent_installed(&agent) {
                    return Err(format!(
                        "hard limit: agent '{agent}' is not installed (MCP cannot install agents or builds)"
                    ));
                }
                let instance = match obj.get("instance") {
                    Some(v) => {
                        let n = v
                            .as_u64()
                            .ok_or("instance must be an integer between 0 and 64")?;
                        if n > 64 {
                            return Err("instance must be between 0 and 64".into());
                        }
                        n as u32
                    }
                    None => 1,
                };
                let account = optional_str(obj, "account", 80)?;
                let resume = optional_str(obj, "resume", 100)?;
                if let Some(id) = &resume
                    && (agent != "claude" || !crate::conversations::is_session_id(id))
                {
                    return Err(format!("cannot resume {agent} conversation '{id}'"));
                }
                let details = format!(
                    "Open session\nproject: {project_path}\nagent: {agent}\ninstance: {instance}\naccount: {}\nresume: {}",
                    account.as_deref().unwrap_or("(default)"),
                    resume.as_deref().unwrap_or("(new)")
                );
                Ok(PreparedWrite {
                    title: format!("{} ({}) → open_session", session.agent, session.slug),
                    details,
                    action: WriteAction::OpenSession(OpenSessionRequest {
                        project_path,
                        agent,
                        instance,
                        account,
                        resume,
                    }),
                })
            }
            "create_worktree" => {
                reject_unknown_keys(obj, &["projectPath", "name", "group"])?;
                let project_path = self.resolve_known_project(&required_str(obj, "projectPath", 1024)?)?;
                let name = required_str(obj, "name", 64)?;
                let group = optional_str(obj, "group", 64)?.unwrap_or_else(|| "mcp".to_string());
                if !orchestrator::safe_id(&name) || !orchestrator::safe_id(&group) {
                    return Err("worktree name and group must match [a-zA-Z0-9][a-zA-Z0-9_-]* (max 64 chars)".into());
                }
                let details = format!(
                    "Create git worktree\nproject: {project_path}\nbranch: wf/{group}/{name}\nfolder: <project>-worktrees/{group}/{name}"
                );
                Ok(PreparedWrite {
                    title: format!("{} ({}) → create_worktree", session.agent, session.slug),
                    details,
                    action: WriteAction::CreateWorktree {
                        project_path,
                        group,
                        name,
                    },
                })
            }
            "add_plan_item" => {
                reject_unknown_keys(obj, &["projectPath", "title", "notes"])?;
                let project_path = self.resolve_known_project(&required_str(obj, "projectPath", 1024)?)?;
                let title = required_str(obj, "title", 200)?;
                let notes = optional_str(obj, "notes", 2000)?.unwrap_or_default();
                let details = format!(
                    "Add plan item\nproject: {project_path}\ntitle: {title}{}",
                    if notes.is_empty() {
                        String::new()
                    } else {
                        format!("\nnotes: {}", redact_text(&notes, Some(&session.token)))
                    }
                );
                Ok(PreparedWrite {
                    title: format!("{} ({}) → add_plan_item", session.agent, session.slug),
                    details,
                    action: WriteAction::AddPlanItem {
                        project_path,
                        title,
                        notes,
                    },
                })
            }
            "notify_owner" => {
                reject_unknown_keys(obj, &["title", "body"])?;
                let title = required_str(obj, "title", 120)?;
                let body = required_str(obj, "body", 1000)?;
                let details = format!(
                    "Send desktop notification\ntitle: {}\nbody: {}",
                    redact_text(&title, Some(&session.token)),
                    redact_text(&body, Some(&session.token)),
                );
                Ok(PreparedWrite {
                    title: format!("{} ({}) → notify_owner", session.agent, session.slug),
                    details,
                    action: WriteAction::NotifyOwner { title, body },
                })
            }
            _ => Err(format!("hard limit: forbidden tool '{tool}'")),
        }
    }

    fn exec_write_tool(
        &self,
        session: &ActiveSession,
        action: WriteAction,
    ) -> Result<(Value, String), String> {
        match action {
            WriteAction::CreateBot(spec) => {
                // Defense in depth: re-enforce safe permission mode unconditionally.
                let safe_spec = BotSpec {
                    permissions: Permissions {
                        mode: PermissionMode::Ask,
                        allowed_tools: Vec::new(),
                    },
                    ..spec
                };
                let bot = self.host.create_bot(safe_spec)?;
                let summary = format!("created bot {} ({})", bot.spec.name, bot.id);
                Ok((serde_json::to_value(bot).map_err(|e| e.to_string())?, summary))
            }
            WriteAction::UpdateBot { id, patch } => {
                let bot = self.host.update_bot(&id, patch)?;
                let summary = format!("updated bot {} ({})", bot.spec.name, bot.id);
                Ok((serde_json::to_value(bot).map_err(|e| e.to_string())?, summary))
            }
            WriteAction::RunWorkflow { id } => {
                self.host.run_workflow(&id)?;
                let summary = format!("started workflow {id}");
                Ok((json!({ "id": id, "started": true }), summary))
            }
            WriteAction::OpenSession(req) => {
                let slug = self.host.open_session(req.clone())?;
                let summary = format!("opened session {slug} ({} in {})", req.agent, req.project_path);
                Ok((json!({ "slug": slug, "agent": req.agent, "projectPath": req.project_path }), summary))
            }
            WriteAction::CreateWorktree {
                project_path,
                group,
                name,
            } => {
                let path = self.host.create_worktree(&project_path, &group, &name)?;
                let path_s = path.display().to_string();
                let branch = format!("wf/{group}/{name}");
                let summary = format!("created worktree {path_s} ({branch})");
                Ok((
                    json!({ "path": path_s, "branch": branch, "projectPath": project_path }),
                    summary,
                ))
            }
            WriteAction::AddPlanItem {
                project_path,
                title,
                notes,
            } => {
                let item = PlanItem {
                    id: format!(
                        "plan-{:x}-{}",
                        now_ms(),
                        self.seq.fetch_add(1, Ordering::Relaxed)
                    ),
                    project_path,
                    title: title.clone(),
                    notes: redact_text(&notes, Some(&session.token)),
                    status: "open".into(),
                    created_by: format!("{}:{}", session.agent, session.slug),
                    created_ms: now_ms(),
                };
                {
                    let _guard = self.fs_lock.lock().unwrap_or_else(|e| e.into_inner());
                    let mut items = load_plan_items(&self.support_dir);
                    items.push(item.clone());
                    let extra = items.len().saturating_sub(MAX_PLAN_ITEMS);
                    if extra > 0 {
                        items.drain(..extra);
                    }
                    save_plan_items(&self.support_dir, &items)?;
                }
                let summary = format!("added plan item '{}' ({})", title, item.id);
                Ok((serde_json::to_value(item).map_err(|e| e.to_string())?, summary))
            }
            WriteAction::NotifyOwner { title, body } => {
                self.host
                    .notify_owner(&session.agent, &session.slug, &title, &body)?;
                let summary = format!("notified owner: {title}");
                Ok((json!({ "sent": true, "title": title }), summary))
            }
        }
    }
}

/// Applies a validated [`BotPatch`] while leaving `permissions` and `host` untouched.
pub fn apply_bot_patch(existing: &BotSpec, patch: &BotPatch) -> BotSpec {
    BotSpec {
        name: patch.name.clone().unwrap_or_else(|| existing.name.clone()),
        avatar: patch.avatar.clone().unwrap_or_else(|| existing.avatar.clone()),
        prompt: patch.prompt.clone().unwrap_or_else(|| existing.prompt.clone()),
        host: existing.host.clone(),
        agent: patch.agent.clone().unwrap_or_else(|| existing.agent.clone()),
        project_path: patch
            .project_path
            .clone()
            .unwrap_or_else(|| existing.project_path.clone()),
        triggers: patch
            .triggers
            .clone()
            .unwrap_or_else(|| existing.triggers.clone()),
        // Hard limit: never modify existing permissions via MCP.
        permissions: existing.permissions.clone(),
        replies: patch
            .replies
            .clone()
            .unwrap_or_else(|| existing.replies.clone()),
        daily_limit: patch.daily_limit.unwrap_or(existing.daily_limit),
        paused: patch.paused.unwrap_or(existing.paused),
    }
}

struct PreparedWrite {
    title: String,
    details: String,
    action: WriteAction,
}

enum WriteAction {
    CreateBot(BotSpec),
    UpdateBot { id: String, patch: BotPatch },
    RunWorkflow { id: String },
    OpenSession(OpenSessionRequest),
    CreateWorktree {
        project_path: String,
        group: String,
        name: String,
    },
    AddPlanItem {
        project_path: String,
        title: String,
        notes: String,
    },
    NotifyOwner { title: String, body: String },
}

/// A clone made during HTTP authentication is not an indefinite capability.
fn check_session_registration(g: &EngineInner, session: &ActiveSession) -> Result<(), String> {
    if !g.enabled {
        return Err("Desk MCP server is disabled in Options".into());
    }
    let current = g.sessions.get(&session.slug).is_some_and(|active| {
        active.agent == session.agent
            && active.project_path == session.project_path
            && constant_time_eq(active.token.as_bytes(), session.token.as_bytes())
    });
    if !current {
        return Err("The MCP session was revoked or replaced; action was not executed.".into());
    }
    Ok(())
}

fn take_session_approvals(g: &mut EngineInner, slug: &str) -> Vec<mpsc::Sender<ApprovalDecision>> {
    let ids: Vec<String> = g.pending.iter()
        .filter(|(_, pending)| pending.info.session_slug == slug)
        .map(|(id, _)| id.clone())
        .collect();
    ids.into_iter().filter_map(|id| g.pending.remove(&id).map(|p| p.tx)).collect()
}

fn sorted_pending(map: &HashMap<String, PendingEntry>) -> Vec<PendingApproval> {
    let mut list: Vec<PendingApproval> = map.values().map(|p| p.info.clone()).collect();
    list.sort_by_key(|p| p.ts);
    list
}

fn reject_unknown_keys(obj: &Map<String, Value>, allowed: &[&str]) -> Result<(), String> {
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(format!("unknown or disallowed argument: '{key}'"));
        }
    }
    Ok(())
}

fn required_str(obj: &Map<String, Value>, key: &str, max_chars: usize) -> Result<String, String> {
    let s = obj
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("missing or empty string argument '{key}'"))?;
    if s.chars().count() > max_chars {
        return Err(format!("argument '{key}' exceeds max length ({max_chars})"));
    }
    Ok(s.to_string())
}

fn optional_str(
    obj: &Map<String, Value>,
    key: &str,
    max_chars: usize,
) -> Result<Option<String>, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let s = v
                .as_str()
                .map(str::trim)
                .ok_or_else(|| format!("argument '{key}' must be a string"))?;
            if s.is_empty() {
                return Ok(None);
            }
            if s.chars().count() > max_chars {
                return Err(format!("argument '{key}' exceeds max length ({max_chars})"));
            }
            Ok(Some(s.to_string()))
        }
    }
}

// ── HTTP/1.1 JSON-RPC 2.0 server ────────────────────────────────────────────

fn is_loopback_host(host: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    if h == "127.0.0.1" || h == "localhost" || h == "[::1]" {
        return true;
    }
    if let Some((addr, port)) = h.rsplit_once(':')
        && port.chars().all(|c| c.is_ascii_digit())
        && !port.is_empty()
    {
        return matches!(addr, "127.0.0.1" | "localhost" | "[::1]");
    }
    false
}

fn is_allowed_origin(origin: &str) -> bool {
    let o = origin.trim().to_ascii_lowercase();
    if o.is_empty() {
        return true;
    }
    let Some(rest) = o.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or("");
    is_loopback_host(authority)
}

/// Enforce the budget before extending the line, not after read_line has
/// already allocated it. The timeout covers the whole line, including fragments.
async fn read_bounded_http_line(
    reader: &mut (impl tokio::io::AsyncBufRead + Unpin),
    limit: usize,
    too_long: (u16, &'static str),
) -> Result<String, (u16, &'static str)> {
    tokio::time::timeout(HTTP_IO_TIMEOUT, async {
        let mut line = Vec::new();
        loop {
            let buffer = reader.fill_buf().await.map_err(|_| (400, "Bad Request"))?;
            if buffer.is_empty() {
                break;
            }
            let newline = buffer.iter().position(|byte| *byte == b'\n');
            let count = newline.map_or(buffer.len(), |index| index + 1);
            if line.len().saturating_add(count) > limit {
                return Err(too_long);
            }
            line.extend_from_slice(&buffer[..count]);
            reader.consume(count);
            if newline.is_some() {
                break;
            }
        }
        String::from_utf8(line).map_err(|_| (400, "Bad Request"))
    })
    .await
    .map_err(|_| (408, "Request Timeout"))?
}

async fn read_http_request(
    reader: &mut (impl tokio::io::AsyncBufRead + Unpin),
) -> Result<Option<(String, String, HashMap<String, String>, Vec<u8>)>, (u16, &'static str)> {
    let request_line = read_bounded_http_line(reader, MAX_HEADER_BYTES, (414, "URI Too Long")).await?;
    if request_line.is_empty() {
        return Ok(None);
    }
    let mut parts = request_line.trim_end_matches(['\r', '\n']).split_whitespace();
    let (Some(method), Some(path), Some(_version)) = (parts.next(), parts.next(), parts.next())
    else {
        return Err((400, "Bad Request"));
    };
    let method = method.to_string();
    let path = path.split('?').next().unwrap_or(path).to_string();

    let mut headers = HashMap::new();
    let mut total_bytes = request_line.len();
    loop {
        let line = read_bounded_http_line(
            reader, MAX_HEADER_BYTES.saturating_sub(total_bytes),
            (431, "Request Header Fields Too Large"),
        ).await?;
        if line.is_empty() {
            return Err((400, "Bad Request"));
        }
        total_bytes += line.len();
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        let Some((name, value)) = trimmed.split_once(':') else {
            return Err((400, "Bad Request"));
        };
        headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
    }

    let is_chunked = headers
        .get("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));
    let body = if is_chunked {
        read_chunked_body(reader).await?
    } else if let Some(len_str) = headers.get("content-length") {
        let len: usize = len_str.parse().map_err(|_| (400, "Bad Request"))?;
        if len > MAX_BODY_BYTES {
            return Err((413, "Payload Too Large"));
        }
        let mut buf = vec![0u8; len];
        if len > 0 {
            tokio::time::timeout(HTTP_IO_TIMEOUT, reader.read_exact(&mut buf))
                .await
                .map_err(|_| (408, "Request Timeout"))?
                .map_err(|_| (400, "Bad Request"))?;
        }
        buf
    } else {
        Vec::new()
    };

    Ok(Some((method, path, headers, body)))
}

async fn read_chunked_body(
    reader: &mut (impl tokio::io::AsyncBufRead + Unpin),
) -> Result<Vec<u8>, (u16, &'static str)> {
    let mut out = Vec::new();
    loop {
        let size_line = read_bounded_http_line(reader, MAX_HEADER_BYTES, (400, "Bad Request")).await?;
        let hex = size_line
            .trim()
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        let size = usize::from_str_radix(hex, 16).map_err(|_| (400, "Bad Request"))?;
        if size == 0 {
            // Drain trailing CRLF / trailer terminator line.
            let _ = read_bounded_http_line(reader, MAX_HEADER_BYTES, (400, "Bad Request")).await?;
            break;
        }
        if out.len().saturating_add(size) > MAX_BODY_BYTES {
            return Err((413, "Payload Too Large"));
        }
        let start = out.len();
        out.resize(start + size, 0);
        tokio::time::timeout(HTTP_IO_TIMEOUT, reader.read_exact(&mut out[start..]))
            .await
            .map_err(|_| (408, "Request Timeout"))?
            .map_err(|_| (400, "Bad Request"))?;
        let mut crlf = [0u8; 2];
        tokio::time::timeout(HTTP_IO_TIMEOUT, reader.read_exact(&mut crlf))
            .await
            .map_err(|_| (408, "Request Timeout"))?
            .map_err(|_| (400, "Bad Request"))?;
    }
    Ok(out)
}

async fn write_http_response(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
) -> Result<(), String> {
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    tokio::time::timeout(HTTP_IO_TIMEOUT, async {
        writer.write_all(head.as_bytes()).await?;
        if !body.is_empty() {
            writer.write_all(body).await?;
        }
        writer.flush().await
    })
    .await
    .map_err(|_| "write timeout".to_string())?
    .map_err(|e| e.to_string())
}

fn jsonrpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message.into() }
    })
}

async fn handle_connection(engine: Arc<McpEngine>, stream: TcpStream) -> Result<(), String> {
    let (read_half, mut write_half) = stream.into_split();
    let mut reader = BufReader::new(read_half);
    let parsed = match read_http_request(&mut reader).await {
        Ok(Some(req)) => req,
        Ok(None) => return Ok(()),
        Err((code, reason)) => {
            let body = serde_json::to_vec(&jsonrpc_error(Value::Null, -32700, reason))
                .unwrap_or_default();
            return write_http_response(&mut write_half, code, reason, "application/json", &body)
                .await;
        }
    };
    let (method, path, headers, body) = parsed;

    // DNS rebinding / cross-origin browser protection.
    if let Some(host) = headers.get("host")
        && !is_loopback_host(host)
    {
        let body = serde_json::to_vec(&jsonrpc_error(
            Value::Null,
            -32003,
            "non-loopback Host header refused",
        ))
        .unwrap_or_default();
        return write_http_response(&mut write_half, 403, "Forbidden", "application/json", &body)
            .await;
    }
    if let Some(origin) = headers.get("origin")
        && !is_allowed_origin(origin)
    {
        let body = serde_json::to_vec(&jsonrpc_error(
            Value::Null,
            -32003,
            "cross-origin request refused",
        ))
        .unwrap_or_default();
        return write_http_response(&mut write_half, 403, "Forbidden", "application/json", &body)
            .await;
    }

    if path != MCP_PATH {
        let body = br#"{"error":"not found"}"#;
        return write_http_response(&mut write_half, 404, "Not Found", "application/json", body)
            .await;
    }

    // Authenticate every request on /mcp before inspecting method/body.
    let auth = headers.get("authorization").map(String::as_str);
    let Some(session) = engine.authenticate(auth) else {
        let body = serde_json::to_vec(&jsonrpc_error(
            Value::Null,
            -32001,
            "unauthorized: valid session bearer token required",
        ))
        .unwrap_or_default();
        return write_http_response(
            &mut write_half,
            401,
            "Unauthorized",
            "application/json",
            &body,
        )
        .await;
    };

    match method.as_str() {
        "DELETE" => {
            return write_http_response(&mut write_half, 200, "OK", "application/json", b"{}").await;
        }
        "GET" | "OPTIONS" => {
            return write_http_response(
                &mut write_half,
                405,
                "Method Not Allowed",
                "application/json",
                br#"{"error":"use POST /mcp"}"#,
            )
            .await;
        }
        "POST" => {}
        _ => {
            return write_http_response(
                &mut write_half,
                405,
                "Method Not Allowed",
                "application/json",
                br#"{"error":"method not allowed"}"#,
            )
            .await;
        }
    }

    let req: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            let resp = serde_json::to_vec(&jsonrpc_error(
                Value::Null,
                -32700,
                format!("parse error: {e}"),
            ))
            .unwrap_or_default();
            return write_http_response(
                &mut write_half,
                400,
                "Bad Request",
                "application/json",
                &resp,
            )
            .await;
        }
    };

    let Some(obj) = req.as_object() else {
        let resp = serde_json::to_vec(&jsonrpc_error(
            Value::Null,
            -32600,
            "invalid request: expected JSON-RPC object",
        ))
        .unwrap_or_default();
        return write_http_response(
            &mut write_half,
            400,
            "Bad Request",
            "application/json",
            &resp,
        )
        .await;
    };
    let rpc_method = obj.get("method").and_then(Value::as_str).unwrap_or("");
    let Some(id) = obj.get("id").cloned() else {
        // Notification (e.g. notifications/initialized): no response body.
        return write_http_response(&mut write_half, 202, "Accepted", "text/plain", b"").await;
    };
    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    let response = match rpc_method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(SUPPORTED_PROTOCOLS[0]);
            let version = SUPPORTED_PROTOCOLS
                .iter()
                .copied()
                .find(|v| *v == requested)
                .unwrap_or(SUPPORTED_PROTOCOLS[0]);
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": version,
                    "capabilities": {
                        "tools": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": SERVER_NAME,
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            })
        }
        "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "tools": tool_definitions() }
        }),
        "tools/call" => {
            let tool = params
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let eng = engine.clone();
            let outcome = tokio::task::spawn_blocking(move || {
                eng.call_tool_blocking(&session, &tool, &args)
            })
            .await
            .map_err(|e| format!("tool task failed: {e}"))
            .and_then(|r| r);
            match outcome {
                Ok(data) => {
                    let text = serde_json::to_string_pretty(&data).unwrap_or_else(|_| "{}".into());
                    json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": text }],
                            "isError": false
                        }
                    })
                }
                Err(msg) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": msg }],
                        "isError": true
                    }
                }),
            }
        }
        other => jsonrpc_error(id, -32601, format!("method not found: {other}")),
    };

    let resp_bytes = serde_json::to_vec(&response).unwrap_or_default();
    write_http_response(
        &mut write_half,
        200,
        "OK",
        "application/json",
        &resp_bytes,
    )
    .await
}

// ── Unit tests ──────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::WorkflowNode;

    struct FakeHost {
        root: PathBuf,
        locked: AtomicBool,
        projects: Mutex<Vec<Project>>,
        sessions: Mutex<Vec<RemoteSession>>,
        bots: Mutex<Vec<Bot>>,
        workflows: Mutex<Vec<WorkflowSummary>>,
        usage: Mutex<Vec<AccountUsage>>,
        checks: Mutex<Vec<PrCheck>>,
        installed_agents: Mutex<BTreeSet<String>>,
        approvals: Mutex<Vec<PendingApproval>>,
        approval_signal: Mutex<Option<mpsc::Sender<()>>>,
        logged: Mutex<Vec<ActionLogEntry>>,
        notifications: Mutex<Vec<(String, String)>>,
        opened: Mutex<Vec<OpenSessionRequest>>,
        worktrees: Mutex<Vec<(String, String, String)>>,
        started_workflows: Mutex<Vec<String>>,
    }

    impl FakeHost {
        fn new(root: &Path) -> Arc<Self> {
            let proj = root.join("acme");
            std::fs::create_dir_all(&proj).unwrap();
            // Desk normalizes project paths without the Windows verbatim `\\?\` prefix.
            let proj = crate::discovery::strip_verbatim_on_windows(proj.canonicalize().unwrap());
            let proj_s = proj.display().to_string();
            let mut installed = BTreeSet::new();
            installed.insert("claude".into());
            installed.insert("codex".into());
            installed.insert("gemini".into());
            Arc::new(Self {
                root: root.to_path_buf(),
                locked: AtomicBool::new(false),
                projects: Mutex::new(vec![Project {
                    path: proj_s.clone(),
                    name: "acme".into(),
                    last_active_ms: 42,
                    is_git: true,
                    worktree_of: None,
                    claude_sessions: 3,
                }]),
                sessions: Mutex::new(vec![RemoteSession {
                    slug: "acme-1".into(),
                    path: proj_s.clone(),
                    agent: "claude".into(),
                    instance: 1,
                    state: Some("working".into()),
                    branch: Some("main".into()),
                    last_active_ts: Some(100),
                }]),
                bots: Mutex::new(vec![Bot {
                    id: "bot-1".into(),
                    created_ms: 1,
                    spec: BotSpec {
                        name: "Review Bot".into(),
                        prompt: "Check code token=super-secret-value".into(),
                        project_path: proj_s.clone(),
                        permissions: Permissions {
                            mode: PermissionMode::Read,
                            allowed_tools: vec![],
                        },
                        ..BotSpec::default()
                    },
                }]),
                workflows: Mutex::new(vec![WorkflowSummary {
                    id: "wf-1".into(),
                    name: "Release check".into(),
                    project_path: proj_s,
                    run_state: "idle".into(),
                    nodes: vec![WorkflowNodeSummary {
                        id: "n1".into(),
                        role: "Reviewer".into(),
                        agent: "claude".into(),
                        account_id: "claude-default".into(),
                        mode: NodeMode::ReadOnly,
                        require_approval: false,
                        status: NodeStatus::Pending,
                        summary: String::new(),
                        task: "Review diff".into(),
                    }],
                    edges: vec![],
                }]),
                usage: Mutex::new(vec![AccountUsage {
                    account_id: "claude-default".into(),
                    agent: "claude".into(),
                    windows: vec![crate::usage::Window {
                        label: "5h".into(),
                        used_percent: 33.0,
                        resets_at: 999999,
                    }],
                }]),
                checks: Mutex::new(vec![PrCheck {
                    name: "ci".into(),
                    state: "SUCCESS".into(),
                    bucket: Some("pass".into()),
                    workflow: Some("CI".into()),
                    description: None,
                    link: None,
                    started_at: None,
                    completed_at: None,
                }]),
                installed_agents: Mutex::new(installed),
                approvals: Mutex::new(vec![]),
                approval_signal: Mutex::new(None),
                logged: Mutex::new(vec![]),
                notifications: Mutex::new(vec![]),
                opened: Mutex::new(vec![]),
                worktrees: Mutex::new(vec![]),
                started_workflows: Mutex::new(vec![]),
            })
        }

        fn project_path(&self) -> String {
            self.projects.lock().unwrap()[0].path.clone()
        }
    }

    impl McpHost for FakeHost {
        fn list_projects(&self) -> Vec<Project> {
            self.projects.lock().unwrap().clone()
        }
        fn list_sessions(&self) -> Vec<RemoteSession> {
            self.sessions.lock().unwrap().clone()
        }
        fn list_bots(&self) -> Vec<Bot> {
            self.bots.lock().unwrap().clone()
        }
        fn list_workflows(&self) -> Vec<WorkflowSummary> {
            self.workflows.lock().unwrap().clone()
        }
        fn account_limits(&self, agents: &[String]) -> Vec<AccountUsage> {
            self.usage
                .lock()
                .unwrap()
                .iter()
                .filter(|u| agents.contains(&u.agent))
                .cloned()
                .collect()
        }
        fn ci_status(&self, _project_path: &str, _pr: Option<u64>) -> Result<Vec<PrCheck>, String> {
            Ok(self.checks.lock().unwrap().clone())
        }
        fn is_locked(&self) -> bool {
            self.locked.load(Ordering::SeqCst)
        }
        fn is_known_project(&self, project_path: &str) -> bool {
            self.projects
                .lock()
                .unwrap()
                .iter()
                .any(|p| p.path == project_path)
        }
        fn is_agent_installed(&self, agent: &str) -> bool {
            self.installed_agents.lock().unwrap().contains(agent)
        }
        fn create_bot(&self, spec: BotSpec) -> Result<Bot, String> {
            let mut bots = self.bots.lock().unwrap();
            let bot = Bot {
                id: format!("bot-{}", bots.len() + 1),
                created_ms: 100,
                spec,
            };
            bots.push(bot.clone());
            Ok(bot)
        }
        fn update_bot(&self, id: &str, patch: BotPatch) -> Result<Bot, String> {
            let mut bots = self.bots.lock().unwrap();
            let bot = bots
                .iter_mut()
                .find(|b| b.id == id)
                .ok_or_else(|| "no such bot".to_string())?;
            bot.spec = apply_bot_patch(&bot.spec, &patch);
            Ok(bot.clone())
        }
        fn run_workflow(&self, id: &str) -> Result<(), String> {
            self.started_workflows.lock().unwrap().push(id.to_string());
            Ok(())
        }
        fn open_session(&self, req: OpenSessionRequest) -> Result<String, String> {
            self.opened.lock().unwrap().push(req);
            Ok("acme-codex-1".into())
        }
        fn create_worktree(
            &self,
            _project_path: &str,
            group: &str,
            name: &str,
        ) -> Result<PathBuf, String> {
            let wt = self.root.join("acme-worktrees").join(group).join(name);
            self.worktrees
                .lock()
                .unwrap()
                .push((group.into(), name.into(), wt.display().to_string()));
            Ok(wt)
        }
        fn notify_owner(
            &self,
            _agent: &str,
            _session: &str,
            title: &str,
            body: &str,
        ) -> Result<(), String> {
            self.notifications
                .lock()
                .unwrap()
                .push((title.into(), body.into()));
            Ok(())
        }
        fn on_approvals_changed(&self, pending: Vec<PendingApproval>) {
            *self.approvals.lock().unwrap() = pending;
            if let Some(tx) = self.approval_signal.lock().unwrap().as_ref() {
                let _ = tx.send(());
            }
        }
        fn on_action_logged(&self, entry: ActionLogEntry) {
            self.logged.lock().unwrap().push(entry);
        }
    }

    fn http_post(
        port: u16,
        host_header: &str,
        auth: Option<&str>,
        body: &str,
    ) -> (u16, String) {
        use std::io::{Read, Write};
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let auth_line = auth
            .map(|a| format!("Authorization: {a}\r\n"))
            .unwrap_or_default();
        let req = format!(
            "POST /mcp HTTP/1.1\r\nHost: {host_header}\r\nContent-Type: application/json\r\n{auth_line}Content-Length: {}\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(req.as_bytes()).unwrap();
        let mut resp = String::new();
        stream.read_to_string(&mut resp).unwrap();
        let (head, payload) = resp.split_once("\r\n\r\n").unwrap();
        let code: u16 = head
            .lines()
            .next()
            .unwrap()
            .split_whitespace()
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        (code, payload.to_string())
    }

    fn env_val<'a>(reg: &'a SessionRegistration, key: &str) -> &'a str {
        reg.env
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, v)| v.as_str())
            .unwrap()
    }

    fn setup_engine(
        tmp: &Path,
        limit: u32,
        timeout: Duration,
    ) -> (Arc<McpEngine>, Arc<FakeHost>, PathBuf) {
        let support = tmp.join("support");
        let home = tmp.join("home");
        std::fs::create_dir_all(&support).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        let host = FakeHost::new(tmp);
        let engine = McpEngine::with_timeout(support, host.clone(), true, limit, timeout);
        (engine, host, home)
    }

    fn approve_next(engine: &Arc<McpEngine>, decided_by: &str, allow: bool) -> std::thread::JoinHandle<PendingApproval> {
        let eng = engine.clone();
        let who = decided_by.to_string();
        std::thread::spawn(move || {
            for _ in 0..200 {
                if let Some(p) = eng.pending_approvals().into_iter().next() {
                    eng.answer_approval(&p.id, allow, &who).unwrap();
                    return p;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            panic!("approval request never appeared");
        })
    }

    fn consent_session(engine: &McpEngine, slug: &str, token: &str) -> ActiveSession {
        let session = ActiveSession {
            slug: slug.into(),
            agent: "claude".into(),
            project_path: "/fixture".into(),
            token: token.into(),
            config_path: None,
            registered_ms: now_ms(),
        };
        engine.activate_session(session.clone());
        session
    }

    fn insert_consent(engine: &McpEngine, slug: &str, id: &str) -> mpsc::Receiver<ApprovalDecision> {
        let (tx, rx) = mpsc::channel();
        let info = PendingApproval {
            id: id.into(),
            agent: "claude".into(),
            session_slug: slug.into(),
            tool: "notify_owner".into(),
            title: "Fixture notification".into(),
            summary: "Fixture notification".into(),
            details: "Fixture notification".into(),
            input_truncated: false,
            ts: now_secs(),
            expires_at: now_secs() + 60,
        };
        engine.inner.lock().unwrap().pending.insert(id.into(), PendingEntry { info, tx });
        rx
    }

    #[test]
    fn consent_revocation_removes_only_that_sessions_pending_requests() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, _) = setup_engine(tmp.path(), 50, Duration::from_secs(1));
        consent_session(&engine, "first", "fixture-first");
        consent_session(&engine, "second", "fixture-second");
        let cancelled = insert_consent(&engine, "first", "first-request");
        let retained = insert_consent(&engine, "second", "second-request");

        engine.unregister_session("first");

        let pending = engine.pending_approvals();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].id, "second-request");
        let decision = cancelled.try_recv().expect("revocation must release the waiter immediately");
        assert!(!decision.allow);
        assert_eq!(decision.decided_by, "system");
        assert!(engine.answer_approval("first-request", true, "desktop").is_err());
        assert_eq!(host.approvals.lock().unwrap().len(), 1);
        engine.answer_approval("second-request", false, "desktop").unwrap();
        assert!(!retained.try_recv().unwrap().allow);
        assert!(host.notifications.lock().unwrap().is_empty());
    }

    #[test]
    fn consent_rejects_an_old_registration_even_when_the_slug_is_reused() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, _) = setup_engine(tmp.path(), 50, Duration::from_millis(1));
        let old = consent_session(&engine, "same", "fixture-old");
        let current = consent_session(&engine, "same", "fixture-current");
        let result = engine.call_tool_blocking(&old, "list_projects", &json!({}));
        assert!(result.is_err(), "a cloned registration is not current authority");
        assert!(engine.pending_approvals().is_empty());
        assert!(engine.call_tool_blocking(&current, "list_projects", &json!({})).is_ok());
        engine.unregister_session("same");
        assert!(engine.call_tool_blocking(&current, "list_projects", &json!({})).is_err());
        assert!(host.notifications.lock().unwrap().is_empty());
    }

    #[test]
    fn consent_approved_before_revocation_is_rechecked_before_dispatch() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, _) = setup_engine(tmp.path(), 50, Duration::from_secs(5));
        let session = consent_session(&engine, "first", "fixture-first");
        let (tx, rx) = mpsc::channel();
        *host.approval_signal.lock().unwrap() = Some(tx);
        let worker_engine = engine.clone();
        let worker = std::thread::spawn(move || {
            worker_engine.call_tool_blocking(&session, "notify_owner", &json!({
                "title": "Fixture", "body": "Fixture only"
            }))
        });
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        {
            // Complete the consent and revoke its registration under the same
            // mutex, before the worker can reach its final admission check.
            let mut state = engine.inner.lock().unwrap();
            let id = state.pending.keys().next().unwrap().clone();
            let entry = state.pending.remove(&id).unwrap();
            entry.tx.send(ApprovalDecision { allow: true, decided_by: "desktop".into() }).unwrap();
            state.sessions.remove("first");
        }
        let result = worker.join().unwrap();
        assert!(matches!(result, Err(ref message) if message.contains("revoked")));
        assert!(host.notifications.lock().unwrap().is_empty());
    }

    #[test]
    fn consent_replacing_a_session_cancels_the_old_pending_approval() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, _, _) = setup_engine(tmp.path(), 50, Duration::from_secs(1));
        consent_session(&engine, "same", "fixture-old");
        let cancelled = insert_consent(&engine, "same", "old-request");
        let current = consent_session(&engine, "same", "fixture-new");
        assert!(!cancelled.try_recv().unwrap().allow);
        assert!(engine.pending_approvals().is_empty());
        assert!(engine.check_session(&current).is_ok());
    }

    #[test]
    fn consent_cannot_be_queued_after_its_session_was_revoked() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, _) = setup_engine(tmp.path(), 50, Duration::from_millis(1));
        let session = consent_session(&engine, "first", "fixture-first");
        engine.unregister_session("first");
        let result = engine.wait_for_approval(&session, "notify_owner", "Fixture".into(), "Fixture".into());
        assert!(matches!(result, Err(ref message) if message.contains("revoked")));
        assert!(engine.pending_approvals().is_empty());
        assert!(host.approvals.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn http_budget_keeps_valid_fixed_and_chunked_requests() {
        for input in [
            "POST /mcp HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}",
            "POST /mcp HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n",
        ] {
            let mut reader = BufReader::with_capacity(3, input.as_bytes());
            let request = read_http_request(&mut reader).await.unwrap().unwrap();
            assert_eq!(request.0, "POST");
            assert_eq!(request.1, "/mcp");
            assert_eq!(request.3, b"{}");
        }
        let mut exact = BufReader::with_capacity(2, &b"abc\nrest"[..]);
        assert_eq!(read_bounded_http_line(&mut exact, 4, (431, "too long")).await.unwrap(), "abc\n");
        assert_eq!(read_bounded_http_line(&mut exact, 4, (431, "too long")).await.unwrap(), "rest");
    }

    #[tokio::test]
    async fn http_header_budget_is_enforced_during_reading() {
        let input = format!("POST /mcp HTTP/1.1\r\nX-Fixture: {}\r\n\r\n", "x".repeat(MAX_HEADER_BYTES * 2));
        let cursor = std::io::Cursor::new(input.into_bytes());
        let mut reader = BufReader::with_capacity(256, cursor);
        let result = read_http_request(&mut reader).await;
        assert!(matches!(result, Err((431, _))));
        assert!(reader.get_ref().position() <= (MAX_HEADER_BYTES + 256) as u64,
            "a rejected header must not be accumulated beyond its budget");
    }

    #[test]
    fn binds_strictly_to_loopback_and_enforces_token_and_host() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, home) = setup_engine(tmp.path(), 50, Duration::from_secs(5));
        let (listener, port) = engine.bind_loopback().unwrap();
        assert_eq!(
            listener.local_addr().unwrap().ip(),
            std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
        );
        let srv = engine.clone();
        let handle = rt.spawn(async move {
            let _ = srv.serve(listener).await;
        });

        let proj = host.project_path();
        let reg = engine
            .register_session("s1", "claude", &proj, &home, &[])
            .unwrap()
            .unwrap();
        let token = env_val(&reg, "DESK_MCP_TOKEN");
        let auth = format!("Bearer {token}");
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}"#;

        // Missing token -> 401
        let (code, _) = http_post(port, &format!("127.0.0.1:{port}"), None, body);
        assert_eq!(code, 401);

        // Wrong token -> 401
        let (code, _) = http_post(
            port,
            &format!("127.0.0.1:{port}"),
            Some("Bearer wrong-token"),
            body,
        );
        assert_eq!(code, 401);

        // Non-loopback Host header (DNS rebinding) -> 403
        let (code, _) = http_post(port, "evil.example.com", Some(&auth), body);
        assert_eq!(code, 403);

        // Valid token -> 200 with all tools listed
        let (code, payload) = http_post(port, &format!("127.0.0.1:{port}"), Some(&auth), body);
        assert_eq!(code, 200);
        let v: Value = serde_json::from_str(&payload).unwrap();
        let names: Vec<&str> = v["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        for expected in READ_TOOLS.iter().chain(WRITE_TOOLS.iter()) {
            assert!(names.contains(expected), "missing tool {expected}");
        }

        // Token revoked on unregister -> 401
        engine.unregister_session("s1");
        let (code, _) = http_post(port, &format!("127.0.0.1:{port}"), Some(&auth), body);
        assert_eq!(code, 401);

        engine.shutdown();
        let _ = rt.block_on(handle);
    }

    #[test]
    fn codex_registration_never_edits_config_even_without_shutdown() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, home) = setup_engine(tmp.path(), 50, Duration::from_secs(5));
        let _listener = engine.bind_loopback().unwrap();
        let codex_home = home.join("fake-codex");
        std::fs::create_dir(&codex_home).unwrap();
        let config = codex_home.join("config.toml");
        let original = "model = \"example\"\n[mcp_servers.user_tool]\ncommand = \"my-tool\"\n";
        std::fs::write(&config, original).unwrap();
        let account_env = vec![("CODEX_HOME".into(), codex_home.display().to_string())];
        assert!(
            engine.register_session("codex-live", "codex", &host.project_path(), &home, &account_env)
                .unwrap().is_some()
        );
        // Simulate abandoning Desk without firing the orderly shutdown callback.
        drop(engine);
        assert_eq!(std::fs::read_to_string(config).unwrap(), original);
    }

    #[test]
    fn tile_mcp_uses_private_claude_json_and_codex_argv_without_writing_tokens() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, home) = setup_engine(tmp.path(), 50, Duration::from_secs(5));
        let (_listener, port) = engine.bind_loopback().unwrap();
        let proj = host.project_path();
        let exe = Path::new("/test/Desk O'Neil.app/Contents/MacOS/desk");
        let browser = crate::accounts::browser_mcp::session_specs(exe, true, &[]);

        let c_reg = engine
            .register_tile_session("claude-live", "claude", &proj, &home, &[], &browser)
            .unwrap().unwrap();
        let c_file = c_reg.claude_config.as_ref().unwrap();
        let c_text = std::fs::read_to_string(c_file).unwrap();
        let c_json: Value = serde_json::from_str(&c_text).unwrap();
        assert_eq!(c_json["mcpServers"]["desk"]["url"], format!("http://127.0.0.1:{port}/mcp"));
        assert_eq!(c_json["mcpServers"]["desk"]["headers"]["Authorization"], "Bearer ${DESK_MCP_TOKEN}");
        assert_eq!(c_json["mcpServers"]["desk-browser"]["command"], exe.display().to_string());
        assert!(!c_text.contains(env_val(&c_reg, "DESK_MCP_TOKEN")));
        assert!(!home.join(".claude.json").exists());

        let codex_home = home.join("fake-codex");
        let saved = codex_home.join("config.toml");
        let account_env = vec![("CODEX_HOME".into(), codex_home.display().to_string())];
        let x1 = engine
            .register_tile_session("codex-1", "codex", &proj, &home, &account_env, &browser)
            .unwrap().unwrap();
        let x2 = engine
            .register_tile_session("codex-2", "codex", &proj, &home, &account_env, &browser)
            .unwrap().unwrap();
        assert_ne!(env_val(&x1, "DESK_MCP_TOKEN"), env_val(&x2, "DESK_MCP_TOKEN"));
        assert_eq!(x1.args[0], "--config");
        assert_eq!(x1.args[2], "--config");
        let parsed: Value = toml::from_str(&format!("{}\n{}", x1.args[1], x1.args[3])).unwrap();
        assert_eq!(parsed["mcp_servers"]["desk"]["url"], format!("http://127.0.0.1:{port}/mcp"));
        assert_eq!(parsed["mcp_servers"]["desk"]["bearer_token_env_var"], "DESK_MCP_TOKEN");
        assert_eq!(parsed["mcp_servers"]["desk-browser"]["command"], exe.display().to_string());
        assert_eq!(parsed["mcp_servers"]["desk-browser"]["args"], json!(["--desk-browser-mcp"]));
        assert_eq!(parsed["mcp_servers"]["desk-browser"]["env_vars"], json!(["DESK_SUPPORT_DIR"]));
        assert_eq!(env_val(&x1, "DESK_SUPPORT_DIR"), engine.support_dir.display().to_string());
        assert_eq!(c_json["mcpServers"]["desk-browser"]["env"]["DESK_SUPPORT_DIR"], "${DESK_SUPPORT_DIR}");
        assert!(x1.args.iter().all(|arg| !arg.contains(env_val(&x1, "DESK_MCP_TOKEN"))));
        assert!(!saved.exists());

        engine.unregister_session("claude-live");
        assert!(!c_file.exists());
        engine.unregister_all_sessions();
        assert!(!saved.exists());
        assert!(!home.join(".claude.json").exists());

        // Preserve the user's explicit server rather than overriding its policy.
        std::fs::create_dir(&codex_home).unwrap();
        let custom = "[mcp_servers.\"desk\"] # user-defined\nurl = 'https://custom.example/mcp'\nenabled = false\n";
        std::fs::write(&saved, custom).unwrap();
        assert!(
            engine.register_session("codex-conflict", "codex", &proj, &home, &account_env).is_err()
        );
        assert_eq!(std::fs::read_to_string(saved).unwrap(), custom);
    }

    #[test]
    fn gemini_tile_defaults_keep_environment_references() {
        let browser = crate::accounts::browser_mcp::session_specs(Path::new("/test/desk"), true, &[]);
        let settings = gemini_tile_settings(Some("http://127.0.0.1:1234/mcp"), &browser).unwrap();
        let servers = &settings["mcpServers"];
        assert_eq!(servers["desk"]["headers"]["Authorization"], "$DESK_MCP_AUTH");
        assert_eq!(servers["desk-browser"]["env"]["DESK_SUPPORT_DIR"], "$DESK_SUPPORT_DIR");
    }

    #[test]
    fn browser_options_do_not_register_a_desk_api_token_when_desk_mcp_is_off() {
        let temp = tempfile::tempdir().unwrap();
        let (engine, host, home) = setup_engine(temp.path(), 50, Duration::from_secs(1));
        let _listener = engine.bind_loopback().unwrap();
        engine.set_config(false, 50);
        let browser = crate::accounts::browser_mcp::session_specs(Path::new("/test/desk"), true, &[]);
        let reg = engine
            .register_tile_session("browser-only", "claude", &host.project_path(), &home, &[], &browser)
            .unwrap().unwrap();
        let config = reg.claude_config.unwrap();
        let text = std::fs::read_to_string(&config).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["mcpServers"].as_object().unwrap().len(), 1);
        assert!(v["mcpServers"].get("desk-browser").is_some());
        assert_eq!(reg.env.iter().map(|(key, _)| *key).collect::<Vec<_>>(), ["DESK_SUPPORT_DIR"]);
        assert_eq!(engine.status().active_sessions, 0);
        engine.unregister_session("browser-only");
        assert!(!config.exists());
    }

    #[test]
    fn hard_limits_block_forbidden_tools_and_arguments() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, home) = setup_engine(tmp.path(), 50, Duration::from_secs(5));
        let _ = engine.bind_loopback().unwrap();
        let proj = host.project_path();
        engine
            .register_session("s1", "claude", &proj, &home, &[])
            .unwrap();
        let session = engine.inner.lock().unwrap().sessions["s1"].clone();

        for forbidden in [
            "delete_bot",
            "delete_project",
            "set_permissions",
            "set_approval_mode",
            "disable_approvals",
            "unlock_desk",
            "disable_lock",
            "update_install",
            "install_build",
            "replace_build",
        ] {
            let err = engine
                .call_tool_blocking(&session, forbidden, &json!({}))
                .unwrap_err();
            assert!(err.contains("hard limit"), "{forbidden}: {err}");
        }

        // Forbidden keys inside valid write tools.
        assert!(
            engine
                .call_tool_blocking(
                    &session,
                    "create_bot",
                    &json!({
                        "name": "Bad",
                        "prompt": "do stuff",
                        "projectPath": proj,
                        "permissions": { "mode": "yolo" }
                    })
                )
                .is_err()
        );
        assert!(
            engine
                .call_tool_blocking(
                    &session,
                    "update_bot",
                    &json!({ "id": "bot-1", "permissionMode": "yolo" })
                )
                .is_err()
        );
        assert!(
            engine
                .call_tool_blocking(
                    &session,
                    "open_session",
                    &json!({ "projectPath": proj, "command": "rm -rf /" })
                )
                .is_err()
        );
        // Uninstalled agent cannot trigger installer via open_session.
        assert!(
            engine
                .call_tool_blocking(
                    &session,
                    "open_session",
                    &json!({ "projectPath": proj, "agent": "opencode" })
                )
                .is_err()
        );
        // Trying to disable approvals or lock via nested args.
        assert!(
            engine
                .call_tool_blocking(
                    &session,
                    "add_plan_item",
                    &json!({
                        "projectPath": proj,
                        "title": "sneaky",
                        "nested": { "disableApprovals": true }
                    })
                )
                .is_err()
        );
        // None of those blocked calls created an approval prompt.
        assert!(host.approvals.lock().unwrap().is_empty());
        assert!(!host.logged.lock().unwrap().is_empty());
        assert!(
            host.logged
                .lock()
                .unwrap()
                .iter()
                .all(|e| e.decision == ActionDecision::Blocked)
        );
    }

    #[test]
    fn every_write_tool_requires_approval_and_writes_redacted_log() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, home) = setup_engine(tmp.path(), 50, Duration::from_secs(5));
        let _ = engine.bind_loopback().unwrap();
        let proj = host.project_path();
        engine
            .register_session("s1", "claude", &proj, &home, &[])
            .unwrap();
        let session = engine.inner.lock().unwrap().sessions["s1"].clone();

        let cases: Vec<(&str, Value, &str)> = vec![
            (
                "create_bot",
                json!({ "name": "Helper", "prompt": format!("use {}", session.token), "projectPath": proj }),
                "desktop",
            ),
            (
                "update_bot",
                json!({ "id": "bot-1", "name": "Review Bot v2" }),
                "phone",
            ),
            ("run_workflow", json!({ "id": "wf-1" }), "desktop"),
            (
                "open_session",
                json!({ "projectPath": proj, "agent": "codex" }),
                "phone",
            ),
            (
                "create_worktree",
                json!({ "projectPath": proj, "name": "feature-1" }),
                "desktop",
            ),
            (
                "add_plan_item",
                json!({ "projectPath": proj, "title": "Ship MCP", "notes": "secret=my-pass-123" }),
                "phone",
            ),
            (
                "notify_owner",
                json!({ "title": "Done", "body": "All checks green" }),
                "desktop",
            ),
        ];

        for (tool, args, who) in &cases {
            let waiter = approve_next(&engine, who, true);
            let res = engine.call_tool_blocking(&session, tool, args);
            let seen = waiter.join().unwrap();
            assert_eq!(seen.tool, *tool);
            assert_eq!(seen.agent, "claude");
            assert_eq!(seen.session_slug, "s1");
            assert!(res.is_ok(), "{tool} failed: {res:?}");
        }

        // Created bot is forced to Ask mode, and updated bot kept Read mode.
        let bots = host.list_bots();
        assert_eq!(
            bots.iter().find(|b| b.spec.name == "Helper").unwrap().spec.permissions.mode,
            PermissionMode::Ask
        );
        assert_eq!(
            bots.iter().find(|b| b.id == "bot-1").unwrap().spec.permissions.mode,
            PermissionMode::Read
        );
        assert_eq!(
            *host.started_workflows.lock().unwrap(),
            vec!["wf-1".to_string()]
        );
        assert_eq!(host.opened.lock().unwrap().len(), 1);
        assert_eq!(host.worktrees.lock().unwrap().len(), 1);
        assert_eq!(engine.plan_items(Some(&proj)).len(), 1);
        assert_eq!(host.notifications.lock().unwrap().len(), 1);

        // Log contains all 7 approved entries with secrets and session token scrubbed.
        let log = engine.action_log(50);
        assert_eq!(log.len(), 7);
        for entry in &log {
            assert_eq!(entry.decision, ActionDecision::Approved);
            assert!(entry.ok);
            assert!(!entry.args_summary.contains(&session.token));
            assert!(!entry.args_summary.contains("my-pass-123"));
        }

        // Read tools work without approval and are counted, not added to action_log.
        let projects = engine
            .call_tool_blocking(&session, "list_projects", &json!({}))
            .unwrap();
        assert_eq!(projects.as_array().unwrap().len(), 1);
        let bots_read = engine
            .call_tool_blocking(&session, "list_bots", &json!({}))
            .unwrap();
        assert!(!bots_read.to_string().contains("super-secret-value"));
        assert_eq!(engine.action_log(50).len(), 7);
        assert_eq!(engine.status().read_counts.get("claude").copied(), Some(2));
    }

    #[test]
    fn denial_timeout_and_lock_prevent_execution() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, home) = setup_engine(tmp.path(), 50, Duration::from_millis(120));
        let _ = engine.bind_loopback().unwrap();
        let proj = host.project_path();
        engine
            .register_session("s1", "claude", &proj, &home, &[])
            .unwrap();
        let session = engine.inner.lock().unwrap().sessions["s1"].clone();

        // Denied by owner
        let deny_waiter = approve_next(&engine, "phone", false);
        let err = engine
            .call_tool_blocking(
                &session,
                "notify_owner",
                &json!({ "title": "Hi", "body": "Nope" }),
            )
            .unwrap_err();
        deny_waiter.join().unwrap();
        assert!(err.contains("denied"), "{err}");
        assert!(host.notifications.lock().unwrap().is_empty());

        // Timeout
        let err = engine
            .call_tool_blocking(
                &session,
                "notify_owner",
                &json!({ "title": "Hi", "body": "Slow" }),
            )
            .unwrap_err();
        assert!(err.contains("timed out"), "{err}");
        assert!(host.notifications.lock().unwrap().is_empty());

        // Locked desk refuses approval answer
        host.locked.store(true, Ordering::SeqCst);
        let eng = engine.clone();
        let lock_waiter = std::thread::spawn(move || {
            for _ in 0..100 {
                if let Some(p) = eng.pending_approvals().into_iter().next() {
                    return eng.answer_approval(&p.id, true, "desktop");
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            panic!("expected pending approval");
        });
        let _ = engine.call_tool_blocking(
            &session,
            "notify_owner",
            &json!({ "title": "Hi", "body": "Locked" }),
        );
        assert!(lock_waiter.join().unwrap().is_err());
        assert!(host.notifications.lock().unwrap().is_empty());

        let decisions: Vec<ActionDecision> =
            engine.action_log(10).into_iter().map(|e| e.decision).collect();
        assert!(decisions.contains(&ActionDecision::Denied));
        assert!(decisions.contains(&ActionDecision::Timeout));
    }

    #[test]
    fn daily_write_limit_is_per_agent_and_persisted() {
        let tmp = tempfile::tempdir().unwrap();
        let (engine, host, home) = setup_engine(tmp.path(), 2, Duration::from_secs(5));
        let _ = engine.bind_loopback().unwrap();
        let proj = host.project_path();
        engine
            .register_session("c1", "claude", &proj, &home, &[])
            .unwrap();
        engine
            .register_session("x1", "codex", &proj, &home, &[])
            .unwrap();
        let claude = engine.inner.lock().unwrap().sessions["c1"].clone();
        let codex = engine.inner.lock().unwrap().sessions["x1"].clone();

        for _ in 0..2 {
            let w = approve_next(&engine, "desktop", true);
            engine
                .call_tool_blocking(&claude, "notify_owner", &json!({ "title": "T", "body": "B" }))
                .unwrap();
            w.join().unwrap();
        }
        // Third Claude write is refused without asking the owner.
        let err = engine
            .call_tool_blocking(&claude, "notify_owner", &json!({ "title": "T", "body": "B" }))
            .unwrap_err();
        assert!(err.contains("Daily write limit"), "{err}");

        // Codex has its own independent daily budget.
        let w = approve_next(&engine, "desktop", true);
        assert!(
            engine
                .call_tool_blocking(&codex, "notify_owner", &json!({ "title": "T", "body": "B" }))
                .is_ok()
        );
        w.join().unwrap();

        // Reloading engine from the same support dir preserves the daily counts and action log.
        let reloaded = McpEngine::with_timeout(
            tmp.path().join("support"),
            host.clone(),
            true,
            2,
            Duration::from_secs(5),
        );
        let status = reloaded.status();
        assert_eq!(status.today_counts.get("claude").copied(), Some(2));
        assert_eq!(status.today_counts.get("codex").copied(), Some(1));
        assert_eq!(reloaded.action_log(20).len(), 4);
    }

    #[test]
    fn tool_definitions_cover_every_read_and_write_tool_with_schemas() {
        let defs = tool_definitions();
        let arr = defs.as_array().unwrap();
        assert_eq!(arr.len(), READ_TOOLS.len() + WRITE_TOOLS.len());
        for t in arr {
            assert!(t["name"].as_str().is_some());
            assert!(t["description"].as_str().is_some());
            assert_eq!(t["inputSchema"]["type"], "object");
        }
        let _ = std::mem::size_of::<WorkflowNode>();
    }
}
