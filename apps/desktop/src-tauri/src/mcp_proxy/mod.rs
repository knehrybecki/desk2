//! Generic lazy-start stdio MCP proxy (`desk --mcp-proxy`).
//!
//! Answers discovery (`initialize`, `tools/list`, `ping`) from a per-server cache and
//! spawns the real MCP server process only on the first tool/resource/prompt call.
//! Enabled by default (owner decision 2.01.2027), with per-server eager opt-out.
pub(crate) mod answers;
mod process;

use crate::accounts::write_atomic;
use answers::{Answers, Step};
use process::ManagedChild;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const SETTINGS_FILE: &str = "settings.json";
const RUNTIME_FILE: &str = "runtime.json";
const QUIET: Duration = Duration::from_secs(10);
const GREETING_LIMIT: Duration = Duration::from_secs(30);
const PROBE_LIMIT: Duration = Duration::from_secs(20);

#[cfg(unix)]
static STOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(unix)]
extern "C" fn handle_stop(_: libc::c_int) {
    STOP.store(true, std::sync::atomic::Ordering::Relaxed);
}

#[cfg(unix)]
fn stopped() -> bool {
    STOP.load(std::sync::atomic::Ordering::Relaxed)
}

#[cfg(not(unix))]
fn stopped() -> bool {
    false
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LazyMcpSettings {
    /// Global switch for lazy-starting stdio MCP servers. Enabled by default.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Server names that must start eagerly with every session.
    #[serde(default)]
    pub eager_servers: BTreeSet<String>,
}

fn default_true() -> bool {
    true
}

impl Default for LazyMcpSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            eager_servers: BTreeSet::new(),
        }
    }
}

/// Server definition written by Desk to `<support>/mcp-proxy/defs/<id>.json` (0600 on Unix)
/// so secret env values never appear in process arguments (`ps`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyServerDef {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeEntry {
    #[serde(default)]
    last_error: Option<String>,
    #[serde(default)]
    last_error_detail: Option<String>,
    #[serde(default)]
    last_started_at: u64,
    #[serde(default)]
    tools_count: usize,
    #[serde(default)]
    cache_updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LazyMcpServerStatus {
    pub id: String,
    pub name: String,
    pub command: String,
    /// `"waiting" | "running" | "eager" | "error"`
    pub state: String,
    pub eager: bool,
    pub builtin: bool,
    pub tools_count: usize,
    pub cache_updated_at: u64,
    pub error: Option<String>,
    pub error_detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LazyMcpOverview {
    pub enabled: bool,
    pub servers: Vec<LazyMcpServerStatus>,
}

pub fn base_dir(support: &Path) -> PathBuf {
    support.join("mcp-proxy")
}

fn defs_dir(support: &Path) -> PathBuf {
    base_dir(support).join("defs")
}

fn cache_dir(support: &Path) -> PathBuf {
    base_dir(support).join("cache")
}

pub fn safe_id(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    if cleaned.is_empty() {
        "server".into()
    } else {
        cleaned
    }
}

pub fn load_settings(support: &Path) -> LazyMcpSettings {
    let path = base_dir(support).join(SETTINGS_FILE);
    std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save_settings(support: &Path, settings: &LazyMcpSettings) -> Result<(), String> {
    let dir = base_dir(support);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    write_atomic(&dir.join(SETTINGS_FILE), &bytes)
}

pub fn set_enabled(support: &Path, enabled: bool) -> Result<LazyMcpSettings, String> {
    let mut settings = load_settings(support);
    settings.enabled = enabled;
    save_settings(support, &settings)?;
    Ok(settings)
}

pub fn set_server_eager(support: &Path, name: &str, eager: bool) -> Result<LazyMcpSettings, String> {
    let mut settings = load_settings(support);
    if eager {
        settings.eager_servers.insert(name.to_string());
    } else {
        settings.eager_servers.remove(name);
    }
    save_settings(support, &settings)?;
    Ok(settings)
}

/// Whether Desk should wrap this stdio MCP server with `desk --mcp-proxy`.
pub fn should_wrap_stdio(settings: &LazyMcpSettings, name: &str, command: &str, args: &[String]) -> bool {
    if !settings.enabled {
        return false;
    }
    if settings.eager_servers.contains(name) {
        return false;
    }
    if name == "desk" || name == "desk-browser" || name.starts_with("desk-browser-") {
        return false;
    }
    if args.iter().any(|a| a == "--mcp-proxy" || a == "--desk-browser-mcp") {
        return false;
    }
    !command.trim().is_empty()
}

pub fn save_def(support: &Path, def: &ProxyServerDef) -> Result<PathBuf, String> {
    let dir = defs_dir(support);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{}.json", safe_id(&def.id)));
    let bytes = serde_json::to_vec_pretty(def).map_err(|e| e.to_string())?;
    write_atomic(&path, &bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(path)
}

pub fn load_def(support: &Path, id: &str) -> Result<ProxyServerDef, String> {
    let path = defs_dir(support).join(format!("{}.json", safe_id(id)));
    let bytes = std::fs::read(&path)
        .map_err(|e| format!("Nie można odczytać definicji serwera MCP „{id}”: {e}"))?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

/// Persist the server definition and return `(desk_exe, ["--mcp-proxy", "--server", id])`.
pub fn wrap_command(support: &Path, def: &ProxyServerDef) -> Result<(String, Vec<String>), String> {
    save_def(support, def)?;
    let exe = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .to_string();
    Ok((
        exe,
        vec![
            "--mcp-proxy".into(),
            "--server".into(),
            safe_id(&def.id),
        ],
    ))
}

/// Wrap stdio entries in a Claude `--mcp-config` JSON object (`{ "mcpServers": { ... } }`)
/// when lazy MCP is enabled and the server is not marked eager.
pub fn wrap_claude_mcp_json(support: &Path, root: &mut Value) {
    let settings = load_settings(support);
    if !settings.enabled {
        return;
    }
    let Some(servers) = root.get_mut("mcpServers").and_then(Value::as_object_mut) else {
        return;
    };
    for (name, entry) in servers.iter_mut() {
        let Some(obj) = entry.as_object_mut() else { continue };
        let Some(command) = obj.get("command").and_then(Value::as_str).map(String::from) else {
            continue;
        };
        let args: Vec<String> = obj
            .get("args")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(String::from)
            .collect();
        if !should_wrap_stdio(&settings, name, &command, &args) {
            continue;
        }
        let env: BTreeMap<String, String> = obj
            .get("env")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
            .collect();
        let cwd = obj.get("cwd").and_then(Value::as_str).map(String::from);
        let def = ProxyServerDef {
            id: safe_id(name),
            name: name.clone(),
            command,
            args,
            env,
            cwd,
        };
        if let Ok((exe, proxy_args)) = wrap_command(support, &def) {
            obj.insert("command".into(), Value::String(exe));
            obj.insert(
                "args".into(),
                Value::Array(proxy_args.into_iter().map(Value::String).collect()),
            );
            obj.remove("env");
        }
    }
}

fn load_runtime(support: &Path) -> BTreeMap<String, RuntimeEntry> {
    let path = base_dir(support).join(RUNTIME_FILE);
    std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn update_runtime(support: &Path, id: &str, f: impl FnOnce(&mut RuntimeEntry)) {
    let dir = base_dir(support);
    let _ = std::fs::create_dir_all(&dir);
    let mut map = load_runtime(support);
    let entry = map.entry(safe_id(id)).or_default();
    f(entry);
    if let Ok(bytes) = serde_json::to_vec_pretty(&map) {
        let _ = write_atomic(&dir.join(RUNTIME_FILE), &bytes);
    }
}

pub fn overview(support: &Path) -> LazyMcpOverview {
    let settings = load_settings(support);
    let runtime = load_runtime(support);
    let mut servers = Vec::new();

    if let Ok(entries) = std::fs::read_dir(defs_dir(support)) {
        for entry in entries.flatten() {
            let Ok(bytes) = std::fs::read(entry.path()) else { continue };
            let Ok(def) = serde_json::from_slice::<ProxyServerDef>(&bytes) else { continue };
            let sid = safe_id(&def.id);
            let rt = runtime.get(&sid).cloned().unwrap_or_default();
            let eager = settings.eager_servers.contains(&def.name);
            let state = if rt.last_error.is_some() {
                "error"
            } else if !settings.enabled || eager {
                "eager"
            } else {
                "waiting"
            };
            let cmd_preview = if def.args.is_empty() {
                def.command.clone()
            } else {
                format!("{} {}", def.command, def.args.join(" "))
            };
            servers.push(LazyMcpServerStatus {
                id: sid,
                name: def.name,
                command: cmd_preview,
                state: state.into(),
                eager,
                builtin: false,
                tools_count: rt.tools_count,
                cache_updated_at: rt.cache_updated_at,
                error: rt.last_error,
                error_detail: rt.last_error_detail,
            });
        }
    }
    servers.sort_by(|a, b| a.name.cmp(&b.name));

    LazyMcpOverview {
        enabled: settings.enabled,
        servers,
    }
}

fn build_child_command(def: &ProxyServerDef, cwd: Option<&Path>) -> Command {
    let mut cmd = crate::background::command(&def.command);
    cmd.args(&def.args);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    } else if let Some(dir) = &def.cwd {
        cmd.current_dir(dir);
    }
    for (k, v) in &def.env {
        cmd.env(k, v);
    }
    cmd
}

fn say(line: &[u8]) {
    let mut out = std::io::stdout().lock();
    if out.write_all(line).is_ok() {
        let _ = out.flush();
    }
}

fn lock_answers(answers: &Mutex<Answers>) -> MutexGuard<'_, Answers> {
    answers.lock().unwrap_or_else(|e| e.into_inner())
}

fn jsonrpc_error(request_line: &str, message: &str, detail: &str) -> Option<String> {
    let v: Value = serde_json::from_str(request_line).ok()?;
    let id = v.get("id")?.clone();
    Some(
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32000,
                "message": message,
                "data": { "stderr": detail }
            }
        })
        .to_string(),
    )
}

struct RunningChild {
    managed: ManagedChild,
    input: ChildStdin,
    said: mpsc::Receiver<()>,
}

impl RunningChild {
    fn start(
        cmd: Command,
        answers: &Arc<Mutex<Answers>>,
        emit: impl Fn(&[u8]) + Send + 'static,
    ) -> Result<Self, String> {
        let mut managed = ManagedChild::spawn(cmd)?;
        let input = managed.child.stdin.take().ok_or("Brak stdin procesu MCP")?;
        let mut output = std::io::BufReader::new(
            managed.child.stdout.take().ok_or("Brak stdout procesu MCP")?,
        );
        let answers = answers.clone();
        let (open, said) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            let _open = open;
            let mut line = Vec::new();
            while output.read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
                let (forward, invalidated) = std::str::from_utf8(&line)
                    .map(|text| lock_answers(&answers).program_says(text))
                    .unwrap_or((true, false));
                if forward {
                    emit(&line);
                }
                if invalidated {
                    emit(b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/tools/list_changed\"}\n");
                }
                line.clear();
            }
        });
        Ok(Self { managed, input, said })
    }

    fn send(&mut self, line: &str) -> Result<(), String> {
        self.input
            .write_all(format!("{line}\n").as_bytes())
            .and_then(|_| self.input.flush())
            .map_err(|e| e.to_string())
    }

    fn ended(&mut self) -> Result<Option<i32>, String> {
        let Some(status) = self.managed.child.try_wait().map_err(|e| e.to_string())? else {
            return Ok(None);
        };
        let _ = self.said.recv_timeout(Duration::from_secs(1));
        Ok(Some(status.code().unwrap_or(1)))
    }

    fn greet(&mut self, answers: &Mutex<Answers>) -> Result<(), String> {
        let (hello, answered, confirmed) = lock_answers(answers).greeting();
        self.send(&hello)?;
        let start = Instant::now();
        while answered.recv_timeout(Duration::from_millis(50)).is_err() {
            if stopped() || start.elapsed() > GREETING_LIMIT || self.ended()?.is_some() {
                let tail = self.managed.stderr_text();
                return Err(if tail.is_empty() {
                    "Serwer MCP nie odpowiedział po uruchomieniu.".into()
                } else {
                    tail
                });
            }
        }
        if confirmed {
            self.send(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)?;
        }
        Ok(())
    }

    fn stop(self) -> i32 {
        let Self { managed, input, said } = self;
        drop(input);
        let code = managed.stop();
        let _ = said.recv_timeout(Duration::from_secs(1));
        code
    }
}

/// CLI entrypoint: `desk --mcp-proxy --server <id> [--cwd <path>]`
pub fn cli_proxy(args: &[String]) -> Result<i32, String> {
    let mut server_id: Option<String> = None;
    let mut cwd: Option<PathBuf> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--server" => {
                i += 1;
                server_id = args.get(i).cloned();
            }
            "--cwd" => {
                i += 1;
                cwd = args.get(i).map(PathBuf::from);
            }
            _ => {}
        }
        i += 1;
    }
    let id = server_id.ok_or("Brak parametru --server dla --mcp-proxy")?;
    let support = crate::env::support_dir();
    let def = load_def(&support, &id)?;
    let effective_cwd = cwd.or_else(|| std::env::current_dir().ok());
    serve(&support, &def, effective_cwd.as_deref())
}

fn serve(support: &Path, def: &ProxyServerDef, cwd: Option<&Path>) -> Result<i32, String> {
    #[cfg(unix)]
    unsafe {
        for sig in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
            libc::signal(sig, handle_stop as *const () as libc::sighandler_t);
        }
    }

    let _ = std::fs::create_dir_all(cache_dir(support));
    let env_keys: Vec<String> = def.env.keys().cloned().collect();
    let fp = answers::fingerprint(&def.command, &def.args, &env_keys, cwd);
    let cache_path = cache_dir(support).join(format!("{}.json", safe_id(&def.id)));
    let answers = Arc::new(Mutex::new(Answers::new(cache_path, fp, false)));

    let mut running: Option<RunningChild> = None;
    let (tx, rx) = mpsc::sync_channel::<String>(1);
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });

    let mut heard = Instant::now();
    loop {
        if stopped() {
            break;
        }
        if let Some(child) = &mut running
            && let Some(code) = child.ended()?
        {
            return Ok(code);
        }
        let rest = running.is_some()
            && heard.elapsed() >= QUIET
            && lock_answers(&answers).may_rest();
        if rest && let Some(unused) = running.take() {
            unused.stop();
        }
        let line = match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(line) => line,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        heard = Instant::now();
        let step = lock_answers(&answers).agent_says(&line, running.is_some());
        match step {
            Step::Answer(reply) => {
                say(format!("{reply}\n").as_bytes());
            }
            Step::Nothing => {}
            Step::Pass { greet } => {
                if running.is_none() {
                    let cmd = build_child_command(def, cwd);
                    match RunningChild::start(cmd, &answers, say) {
                        Ok(mut child) => {
                            if greet {
                                if let Err(err) = child.greet(&answers) {
                                    let _ = child.stop();
                                    let msg = format!(
                                        "Nie udało się uruchomić serwera MCP „{}”.",
                                        def.name
                                    );
                                    update_runtime(support, &def.id, |rt| {
                                        rt.last_error = Some(msg.clone());
                                        rt.last_error_detail = Some(err.clone());
                                    });
                                    if let Some(reply) = jsonrpc_error(&line, &msg, &err) {
                                        say(format!("{reply}\n").as_bytes());
                                    }
                                    continue;
                                }
                            }
                            update_runtime(support, &def.id, |rt| {
                                rt.last_error = None;
                                rt.last_error_detail = None;
                                rt.last_started_at = now_secs();
                            });
                            running = Some(child);
                        }
                        Err(err) => {
                            let msg = format!(
                                "Nie udało się uruchomić serwera MCP „{}”.",
                                def.name
                            );
                            update_runtime(support, &def.id, |rt| {
                                rt.last_error = Some(msg.clone());
                                rt.last_error_detail = Some(err.clone());
                            });
                            if let Some(reply) = jsonrpc_error(&line, &msg, &err) {
                                say(format!("{reply}\n").as_bytes());
                            }
                            continue;
                        }
                    }
                }
                if let Some(child) = &mut running {
                    if let Err(err) = child.send(&line) {
                        if let Some(reply) = jsonrpc_error(&line, "Błąd zapisu do serwera MCP.", &err) {
                            say(format!("{reply}\n").as_bytes());
                        }
                    }
                }
            }
        }
    }

    let (tools_count, updated_at) = {
        let g = lock_answers(&answers);
        (g.tools_count(), g.updated_at())
    };
    if tools_count > 0 {
        update_runtime(support, &def.id, |rt| {
            rt.tools_count = tools_count;
            rt.cache_updated_at = updated_at;
        });
    }

    if let Some(child) = running {
        return Ok(child.stop());
    }
    Ok(0)
}

/// Probe a server right now to refresh its cached `tools/list`, then stop it cleanly.
pub fn probe_refresh(support: &Path, server_id: &str) -> Result<LazyMcpServerStatus, String> {
    let def = load_def(support, server_id)?;
    let _ = std::fs::create_dir_all(cache_dir(support));
    let env_keys: Vec<String> = def.env.keys().cloned().collect();
    let fp = answers::fingerprint(&def.command, &def.args, &env_keys, None);
    let cache_path = cache_dir(support).join(format!("{}.json", safe_id(&def.id)));
    let answers = Arc::new(Mutex::new(Answers::new(cache_path, fp, false)));
    lock_answers(&answers).invalidate();

    let (tx, rx) = mpsc::channel::<String>();
    let cmd = build_child_command(&def, None);
    let mut child = RunningChild::start(cmd, &answers, move |bytes| {
        if let Ok(text) = std::str::from_utf8(bytes) {
            let _ = tx.send(text.to_string());
        }
    })
    .map_err(|err| {
        let msg = format!("Nie udało się uruchomić serwera „{}”.", def.name);
        update_runtime(support, &def.id, |rt| {
            rt.last_error = Some(msg.clone());
            rt.last_error_detail = Some(err.clone());
        });
        format!("{msg} {err}")
    })?;

    let hello = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"desk-probe","version":"1"}}}"#;
    let _ = lock_answers(&answers).agent_says(hello, true);
    child.send(hello)?;
    let start = Instant::now();
    let mut got_hello = false;
    while start.elapsed() < PROBE_LIMIT {
        if let Ok(line) = rx.recv_timeout(Duration::from_millis(100)) {
            if serde_json::from_str::<Value>(&line).is_ok_and(|v| v["id"] == 1) {
                got_hello = true;
                break;
            }
        }
    }
    if !got_hello {
        let tail = child.managed.stderr_text();
        child.stop();
        let msg = format!("Serwer „{}” nie odpowiedział na initialize.", def.name);
        update_runtime(support, &def.id, |rt| {
            rt.last_error = Some(msg.clone());
            rt.last_error_detail = Some(tail.clone());
        });
        return Err(msg);
    }

    let confirmed = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
    let _ = lock_answers(&answers).agent_says(confirmed, true);
    child.send(confirmed)?;

    let list_req = r#"{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}"#;
    let _ = lock_answers(&answers).agent_says(list_req, true);
    child.send(list_req)?;

    let mut got_tools = false;
    while start.elapsed() < PROBE_LIMIT {
        if let Ok(line) = rx.recv_timeout(Duration::from_millis(100)) {
            if serde_json::from_str::<Value>(&line).is_ok_and(|v| v["id"] == 2) {
                got_tools = true;
                break;
            }
        }
    }
    child.stop();

    if !got_tools {
        let msg = format!("Serwer „{}” nie zwrócił listy narzędzi.", def.name);
        update_runtime(support, &def.id, |rt| {
            rt.last_error = Some(msg.clone());
        });
        return Err(msg);
    }

    let (tools_count, updated_at) = {
        let g = lock_answers(&answers);
        (g.tools_count(), g.updated_at())
    };
    update_runtime(support, &def.id, |rt| {
        rt.last_error = None;
        rt.last_error_detail = None;
        rt.tools_count = tools_count;
        rt.cache_updated_at = updated_at;
    });

    let all = overview(support);
    all.servers
        .into_iter()
        .find(|s| s.id == safe_id(&def.id))
        .ok_or_else(|| "Nie znaleziono serwera po odświeżeniu.".into())
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HELLO: &str = r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{"roots":{}},"clientInfo":{"name":"claude","version":"1"}}}"#;
    const CONFIRMED: &str = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
    const LIST: &str = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}"#;
    const CALL: &str = r#"{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"open_page"}}"#;

    #[test]
    fn settings_default_is_enabled_and_eager_persists() {
        let dir = tempfile::tempdir().unwrap();
        let initial = load_settings(dir.path());
        assert!(initial.enabled, "lazy MCP must be enabled by default");
        assert!(initial.eager_servers.is_empty());

        let updated = set_server_eager(dir.path(), "local-watcher", true).unwrap();
        assert!(updated.eager_servers.contains("local-watcher"));
        assert!(!should_wrap_stdio(&updated, "local-watcher", "node", &[]));
        assert!(should_wrap_stdio(&updated, "browser-use", "uvx", &[]));
        assert!(!should_wrap_stdio(&updated, "desk-browser", "desk", &[]));
        assert!(!should_wrap_stdio(&updated, "desk", "desk", &[]));

        let disabled = set_enabled(dir.path(), false).unwrap();
        assert!(!disabled.enabled);
        assert!(!should_wrap_stdio(&disabled, "browser-use", "uvx", &[]));
    }

    #[test]
    fn fingerprint_never_includes_env_values() {
        let dir = tempfile::tempdir().unwrap();
        let env_keys = vec!["API_KEY".to_string(), "TOKEN".to_string()];
        let fp1 = answers::fingerprint("uvx", &["browser-use".into()], &env_keys, Some(dir.path()));
        let fp2 = answers::fingerprint("uvx", &["browser-use".into()], &["TOKEN".into(), "API_KEY".into()], Some(dir.path()));
        assert_eq!(fp1, fp2, "key order must not change fingerprint");

        let cache_path = dir.path().join("cache.json");
        let mut ans = Answers::new(cache_path.clone(), fp1, false);
        assert_eq!(ans.agent_says(HELLO, false), Step::Pass { greet: false });
        assert_eq!(ans.program_says(r#"{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-11-25"}}"#), (true, false));
        let raw = std::fs::read_to_string(&cache_path).unwrap();
        assert!(!raw.contains("SUPER_SECRET_VALUE"));
    }

    #[test]
    fn cache_hit_replay_initialize_and_unknown_tool_invalidation() {
        let dir = tempfile::tempdir().unwrap();
        let cache_path = dir.path().join("srv.json");
        let fp = answers::fingerprint("osmates", &["mcp".into()], &[], None);

        let mut first = Answers::new(cache_path.clone(), fp.clone(), false);
        assert_eq!(first.agent_says(HELLO, false), Step::Pass { greet: false });
        assert_eq!(first.program_says(r#"{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-11-25"}}"#), (true, false));
        first.agent_says(CONFIRMED, true);
        assert_eq!(first.agent_says(LIST, true), Step::Pass { greet: true });
        assert_eq!(first.program_says(r#"{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"open_page"}]}}"#), (true, false));
        assert!(first.may_rest());

        // Second session answers from cache without starting process
        let mut second = Answers::new(cache_path.clone(), fp, false);
        assert!(matches!(second.agent_says(HELLO, false), Step::Answer(_)));
        assert_eq!(second.agent_says(CONFIRMED, false), Step::Nothing);
        assert!(matches!(second.agent_says(LIST, false), Step::Answer(_)));
        assert_eq!(second.agent_says(CALL, false), Step::Pass { greet: true });

        // Unknown tool error invalidates cache and requests list_changed notification
        let (forward, invalidated) = second.program_says(r#"{"jsonrpc":"2.0","id":9,"error":{"code":-32601,"message":"Unknown tool"}}"#);
        assert!(forward);
        assert!(invalidated);
        assert!(!cache_path.exists(), "cache file must be removed on invalidation");
    }

    #[test]
    fn startup_error_returns_jsonrpc_minus_32000() {
        let reply = jsonrpc_error(CALL, "Nie udało się uruchomić serwera.", "ENOENT: uvx").unwrap();
        let v: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(v["id"], 9);
        assert_eq!(v["error"]["code"], -32000);
        assert_eq!(v["error"]["data"]["stderr"], "ENOENT: uvx");
    }

    #[test]
    fn wrap_claude_mcp_json_respects_enabled_and_eager() {
        let dir = tempfile::tempdir().unwrap();
        set_server_eager(dir.path(), "watcher", true).unwrap();
        let mut cfg = json!({
            "mcpServers": {
                "browser-use": { "command": "uvx", "args": ["browser-use"], "env": { "SECRET": "top" } },
                "watcher": { "command": "node", "args": ["watch.js"] },
                "desk": { "type": "http", "url": "http://127.0.0.1:1234/mcp" }
            }
        });
        wrap_claude_mcp_json(dir.path(), &mut cfg);
        assert_eq!(cfg["mcpServers"]["browser-use"]["args"][0], "--mcp-proxy");
        assert!(cfg["mcpServers"]["browser-use"].get("env").is_none());
        assert_eq!(cfg["mcpServers"]["watcher"]["command"], "node");
        assert_eq!(cfg["mcpServers"]["desk"]["type"], "http");
    }
}
