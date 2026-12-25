//! Several accounts per agent. A Claude account is a `CLAUDE_CONFIG_DIR`
//! folder, a Codex one a `CODEX_HOME`, a Gemini one a home for `GEMINI_CLI_HOME`.
//! Each agent also has its built-in account: the CLI's own folder (`~/.claude`
//! ...), which sets no variable, so a session without an account runs exactly
//! as before.
//!
//! desk only creates folders and names the command to log in with; the login
//! runs in a terminal tile. Optional API accounts use the OS Keychain; only
//! the selected child launcher reads their secret.
//!
//! The same module shares Claude's skills and MCP servers with the other
//! agents (`sync_shared`): Claude's files are only read during sync. Explicit
//! browser installation uses the same merge and commit path for all three CLIs.

pub(crate) mod browser_mcp;
pub mod api_keys;
pub(crate) mod skills_hub;
mod classic;
mod switch;
pub use switch::{carry_session, prepare_account_switch};
pub use classic::{Whose, delegated_choice, import_classic, session_accounts, session_choice};

use crate::claude_import::{self, McpSpec};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// Agents that have accounts.
pub const AGENTS: [&str; 4] = ["claude", "codex", "gemini", "agy"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub agent: String,
    pub name: String,
    /// Config folder (for Gemini the home that holds `.gemini`).
    pub dir: String,
    /// The CLI's own folder; cannot be removed or renamed.
    pub builtin: bool,
    pub is_default: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_provider: Option<api_keys::Provider>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_model: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddedAccount {
    pub account: Account,
    /// Run it in a terminal tile to log in.
    pub login_command: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountUsage {
    pub account_id: String,
    pub agent: String,
    pub windows: Vec<crate::usage::Window>,
}

/// A reading with what the accounts screen says about it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountReport {
    #[serde(flatten)]
    pub usage: AccountUsage,
    /// When the numbers were read, Unix seconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<crate::usage::Problem>,
    /// Signs this account in, when that solves the problem.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub login_command: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub mcp_servers: usize,
    pub skills: usize,
    /// Files and folders written (Desk-managed ones only).
    pub targets: Vec<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct Store {
    #[serde(default)]
    accounts: Vec<Stored>,
    /// agent -> account id
    #[serde(default)]
    defaults: BTreeMap<String, String>,
    #[serde(default)]
    builtin_names: BTreeMap<String, String>,
    #[serde(default)]
    classic_imported: bool,
    #[serde(default)]
    classic_ids: BTreeMap<String, String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Stored {
    id: String,
    agent: String,
    name: String,
    /// Existing classic CLI directory. Metadata only, never copied or managed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    api_provider: Option<api_keys::Provider>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    api_model: Option<String>,
}

fn store_path(support: &Path) -> PathBuf {
    support.join("accounts.json")
}

fn accounts_root(support: &Path) -> PathBuf {
    support.join("accounts")
}

fn store_mutex(dir: &Path, name: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<(PathBuf, String), Arc<Mutex<()>>>>> = OnceLock::new();
    let key = (
        std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf()),
        name.to_string(),
    );
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .entry(key)
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

#[cfg(unix)]
struct FsLockGuard {
    file: std::fs::File,
}

#[cfg(unix)]
impl Drop for FsLockGuard {
    fn drop(&mut self) {
        use std::os::unix::io::AsRawFd;
        // SAFETY: `self.file` remains open until after `flock` returns.
        unsafe {
            libc::flock(self.file.as_raw_fd(), libc::LOCK_UN);
        }
    }
}

#[cfg(unix)]
fn acquire_fs_lock(lock_path: &Path) -> Result<FsLockGuard, String> {
    use std::os::unix::io::AsRawFd;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_path)
        .map_err(|e| format!("open lock {}: {e}", lock_path.display()))?;
    loop {
        // SAFETY: `file` owns a valid open file descriptor.
        let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) };
        if rc == 0 {
            return Ok(FsLockGuard { file });
        }
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() != Some(libc::EINTR) {
            return Err(format!("lock {}: {err}", lock_path.display()));
        }
    }
}

#[cfg(not(unix))]
struct FsLockGuard {
    file: Option<std::fs::File>,
    path: PathBuf,
}

#[cfg(not(unix))]
impl Drop for FsLockGuard {
    fn drop(&mut self) {
        self.file.take();
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(not(unix))]
fn acquire_fs_lock(lock_path: &Path) -> Result<FsLockGuard, String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(lock_path)
        {
            Ok(file) => {
                return Ok(FsLockGuard {
                    file: Some(file),
                    path: lock_path.to_path_buf(),
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if std::time::Instant::now() >= deadline {
                    return Err(format!("timed out waiting for lock {}", lock_path.display()));
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(e) => return Err(format!("lock {}: {e}", lock_path.display())),
        }
    }
}

/// Serialize a read-modify-write transaction across both threads and processes.
pub(crate) fn with_store_lock<T>(
    dir: &Path,
    name: &str,
    f: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mutex = store_mutex(dir, name);
    let _mem = mutex.lock().unwrap_or_else(|e| e.into_inner());
    let _fs = acquire_fs_lock(&dir.join(format!(".{name}.lock")))?;
    f()
}

/// Atomically write `bytes` to `path` using a unique temporary file.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("store.json");
    let nonce: u64 = rand::random();
    let tmp = dir.join(format!(".{name}.{}.{nonce:016x}.tmp", std::process::id()));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let res = (|| -> Result<(), String> {
        let mut file = opts.open(&tmp).map_err(|e| e.to_string())?;
        file.write_all(bytes).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
        return res;
    }
    #[cfg(unix)]
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

fn load_strict(support: &Path) -> Result<Store, String> {
    let path = store_path(support);
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Store::default()),
        Err(e) => return Err(format!("read {}: {e}", path.display())),
    };
    serde_json::from_str(&text).map_err(|e| format!("invalid {}: {e}", path.display()))
}

fn save(support: &Path, store: &Store) -> Result<(), String> {
    let text = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    write_atomic(&store_path(support), text.as_bytes())
}

fn builtin_id(agent: &str) -> String {
    format!("{agent}-default")
}

fn builtin_dir(agent: &str, home: &Path) -> PathBuf {
    home.join(match agent {
        "claude" => ".claude",
        "codex" => ".codex",
        _ => "",
    })
}

fn display_name(agent: &str) -> &'static str {
    match agent {
        "claude" => "Claude",
        "codex" => "Codex",
        "agy" => "Antigravity (agy)",
        _ => "Gemini",
    }
}

fn managed_dir(support: &Path, id: &str) -> PathBuf {
    accounts_root(support).join(id)
}

fn check_agent(agent: &str) -> Result<(), String> {
    AGENTS.contains(&agent).then_some(()).ok_or_else(|| format!("no accounts for agent: {agent}"))
}

fn looks_like_claude_dir(path: &Path) -> bool {
    ["settings.json", "projects", "plans", ".credentials.json", "credentials.json", "statsig"]
        .iter()
        .any(|marker| path.join(marker).exists())
}

fn discovered_claude_accounts(
    home: &Path,
    existing_dirs: &HashSet<PathBuf>,
    existing_ids: &HashSet<String>,
    default: &str,
) -> Vec<Account> {
    let Ok(entries) = std::fs::read_dir(home) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Ok(file_name) = entry.file_name().into_string() else {
            continue;
        };
        let Some(suffix) = file_name.strip_prefix(".claude-") else {
            continue;
        };
        if suffix.is_empty() || suffix.starts_with('.') || !looks_like_claude_dir(&path) {
            continue;
        }
        let canon = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        if existing_dirs.contains(&path) || existing_dirs.contains(&canon) {
            continue;
        }
        let base_id = format!("claude-{}", slug(suffix));
        if existing_ids.contains(&base_id) || base_id == builtin_id("claude") {
            continue;
        }
        let mut chars = suffix.chars();
        let pretty = match chars.next() {
            Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
            None => suffix.to_string(),
        };
        found.push(Account {
            id: base_id.clone(),
            agent: "claude".into(),
            name: format!("Claude · {pretty}"),
            dir: path.display().to_string(),
            builtin: false,
            is_default: default == base_id,
            api_provider: None,
            api_model: None,
        });
    }
    found.sort_by(|a, b| a.id.cmp(&b.id));
    found
}

fn accounts_from_store(store: &Store, support: &Path, home: &Path) -> Vec<Account> {
    let mut out = Vec::new();
    for agent in AGENTS.into_iter().chain(["opencode"]) {
        let stored_for_agent: Vec<&Stored> = store.accounts.iter().filter(|a| a.agent == agent).collect();
        let mut existing_dirs = HashSet::new();
        let mut existing_ids = HashSet::new();
        if AGENTS.contains(&agent) {
            let bdir = builtin_dir(agent, home);
            existing_dirs.insert(bdir.clone());
            if let Ok(c) = std::fs::canonicalize(&bdir) { existing_dirs.insert(c); }
            existing_ids.insert(builtin_id(agent));
        }
        for a in &stored_for_agent {
            let dir_path = a.dir.as_ref().map(PathBuf::from).unwrap_or_else(|| managed_dir(support, &a.id));
            existing_dirs.insert(dir_path.clone());
            if let Ok(c) = std::fs::canonicalize(&dir_path) { existing_dirs.insert(c); }
            existing_ids.insert(a.id.clone());
        }
        let discovered = if agent == "claude" {
            discovered_claude_accounts(home, &existing_dirs, &existing_ids, store.defaults.get(agent).map(String::as_str).unwrap_or(""))
        } else {
            Vec::new()
        };
        let default = store
            .defaults
            .get(agent)
            .filter(|d| stored_for_agent.iter().any(|a| &a.id == *d) || discovered.iter().any(|a| &a.id == *d))
            .cloned()
            .unwrap_or_else(|| builtin_id(agent));
        if AGENTS.contains(&agent) { out.push(Account {
            id: builtin_id(agent),
            agent: agent.into(),
            name: store.builtin_names.get(agent).cloned().unwrap_or_else(|| display_name(agent).into()),
            dir: builtin_dir(agent, home).display().to_string(),
            builtin: true,
            is_default: default == builtin_id(agent),
            api_provider: None,
            api_model: None,
        }); }
        for a in stored_for_agent {
            out.push(Account {
                id: a.id.clone(),
                agent: a.agent.clone(),
                name: a.name.clone(),
                dir: a.dir.clone().unwrap_or_else(|| managed_dir(support, &a.id).display().to_string()),
                builtin: false,
                is_default: default == a.id,
                api_provider: a.api_provider,
                api_model: a.api_model.clone(),
            });
        }
        for mut d in discovered {
            d.is_default = default == d.id;
            out.push(d);
        }
    }
    out
}

/// All accounts: per agent the built-in one first, then Desk's, in the order added.
pub fn list(support: &Path, home: &Path) -> Vec<Account> {
    let store = load_strict(support).unwrap_or_default();
    accounts_from_store(&store, support, home)
}

fn slug(name: &str) -> String {
    let s: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect();
    let s = s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    if s.is_empty() { "account".into() } else { s }
}

fn clean_name(name: &str) -> Result<String, String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > 60 {
        return Err("account name must be 1-60 characters".into());
    }
    Ok(n.to_string())
}

/// Create the folder of a new account of `agent`.
pub fn add(support: &Path, home: &Path, agent: &str, name: &str) -> Result<AddedAccount, String> {
    if agent == "agy" { return Err("agy udostępnia własne konto CLI, bez dodatkowych kont w Desku".into()); }
    check_agent(agent)?;
    let name = clean_name(name)?;
    with_store_lock(support, "accounts.json", || {
        let mut store = load_strict(support)?;
        let base = format!("{agent}-{}", slug(&name));
        let mut id = base.clone();
        let mut n = 2;
        while store.accounts.iter().any(|a| a.id == id) || id == builtin_id(agent) {
            id = format!("{base}-{n}");
            n += 1;
        }
        let dir = managed_dir(support, &id);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        store.accounts.push(Stored {
            id: id.clone(),
            agent: agent.into(),
            name,
            dir: None,
            api_provider: None,
            api_model: None,
        });
        save(support, &store)?;
        let account = accounts_from_store(&store, support, home)
            .into_iter()
            .find(|a| a.id == id)
            .ok_or("account vanished")?;
        let login_command = login_command(&account);
        Ok(AddedAccount {
            account,
            login_command,
        })
    })
}

/// The command that logs `account` in, for a terminal tile. Quoted for the
/// shell the tile runs (PowerShell on Windows).
pub fn login_command(account: &Account) -> String {
    let (var, cmd) = match account.agent.as_str() {
        "claude" => ("CLAUDE_CONFIG_DIR", "claude auth login"),
        "codex" => ("CODEX_HOME", "codex login"),
        // Antigravity keeps one login per machine: only the built-in account exists.
        "agy" => return "agy login".to_string(),
        // Gemini asks for the login on its first start.
        _ => ("GEMINI_CLI_HOME", "gemini"),
    };
    if account.builtin {
        return cmd.to_string();
    }
    if cfg!(windows) {
        format!("$env:{var}='{}'; {cmd}", account.dir.replace('\'', "''"))
    } else {
        format!("{var}={} {cmd}", crate::tmux::shell_quote(&account.dir))
    }
}

pub fn rename(support: &Path, id: &str, name: &str) -> Result<(), String> {
    let name = clean_name(name)?;
    with_store_lock(support, "accounts.json", || {
        let mut store = load_strict(support)?;
        let a = store
            .accounts
            .iter_mut()
            .find(|a| a.id == id)
            .ok_or("unknown account (the built-in one cannot be renamed)")?;
        a.name = name;
        save(support, &store)
    })
}

/// Remove an account: its folder (with the login) moves to `accounts/.trash`,
/// it is not deleted. The default falls back to the built-in account.
pub fn remove(support: &Path, id: &str) -> Result<PathBuf, String> {
    if load_strict(support)?.accounts.iter().any(|a| a.id == id && a.api_provider.is_some()) {
        api_keys::remove_with(&api_keys::SystemKeychain, support, id)?;
        return Ok(support.to_path_buf());
    }
    with_store_lock(support, "accounts.json", || {
        let mut store = load_strict(support)?;
        let pos = store
            .accounts
            .iter()
            .position(|a| a.id == id)
            .ok_or("unknown account (the built-in one cannot be removed)")?;
        // An imported directory belongs to classic Desk / the CLI, not to us.
        // Removing the Desk 2 entry must never move its login or any of its files.
        if let Some(external) = store.accounts[pos].dir.clone() {
            store.accounts.remove(pos);
            store.defaults.retain(|_, v| v != id);
            save(support, &store)?;
            return Ok(PathBuf::from(external));
        }
        let dir = managed_dir(support, id);
        let trash = accounts_root(support).join(".trash");
        std::fs::create_dir_all(&trash).map_err(|e| e.to_string())?;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let to = trash.join(format!("{id}-{stamp}"));
        let moved = if dir.exists() {
            std::fs::rename(&dir, &to).map_err(|e| e.to_string())?;
            true
        } else {
            false
        };
        store.accounts.remove(pos);
        store.defaults.retain(|_, v| v != id);
        if let Err(e) = save(support, &store) {
            if moved {
                let _ = std::fs::rename(&to, &dir);
            }
            return Err(e);
        }
        Ok(to)
    })
}

/// Make `id` the account new sessions of its agent use.
pub fn set_default(support: &Path, id: &str) -> Result<(), String> {
    let home = crate::env::home();
    with_store_lock(support, "accounts.json", || {
        let mut store = load_strict(support)?;
        let agent = match store.accounts.iter().find(|a| a.id == id) {
            Some(a) => a.agent.clone(),
            None => AGENTS
                .iter()
                .find(|a| builtin_id(a) == id)
                .map(|a| a.to_string())
                .or_else(|| {
                    accounts_from_store(&store, support, &home)
                        .into_iter()
                        .find(|a| a.id == id)
                        .map(|a| a.agent)
                })
                .ok_or("unknown account")?,
        };
        if id == builtin_id(&agent) {
            store.defaults.remove(&agent);
        } else {
            store.defaults.insert(agent, id.to_string());
        }
        save(support, &store)
    })
}

/// Resolve the effective account id and environment variables for a session of
/// `agent` on account `account` (`None`: the agent's default account).
/// Unknown or wrong-agent explicit account ids are rejected rather than falling back.
pub fn resolve_env(
    support: &Path,
    home: &Path,
    agent: &str,
    account: Option<&str>,
) -> Result<(Option<String>, Vec<(String, String)>), String> {
    let all = list(support, home);
    let selected = match account {
        Some(id) => all.iter().find(|a| a.id == id && a.agent == agent),
        None => all.iter().find(|a| a.agent == agent && a.is_default),
    };
    if let Some(a) = selected.filter(|a| a.api_provider.is_some()) {
        let mut vars = vec![("DESK_API_ACCOUNT".into(), a.id.clone())];
        vars.extend(api_keys::config_env(support, &a.id, a.api_provider.expect("filtered provider")));
        return Ok((Some(a.id.clone()), vars));
    }
    if agent == "agy" {
        if account.is_some_and(|id| id != "agy-default") { return Err("Nieznane konto agy".into()); }
        return Ok((Some("agy-default".into()), vec![]));
    }
    let var = match agent {
        "claude" => "CLAUDE_CONFIG_DIR",
        "codex" => "CODEX_HOME",
        "gemini" => "GEMINI_CLI_HOME",
        "opencode" => {
            if let Some(id) = account {
                return Err(format!("unknown account for {agent}: {id}"));
            }
            // Present once `sync_shared` wrote it.
            let f = opencode_file(support);
            let env = if f.is_file() {
                vec![("OPENCODE_CONFIG".into(), f.display().to_string())]
            } else {
                vec![]
            };
            return Ok((None, env));
        }
        _ => {
            if let Some(id) = account {
                return Err(format!("unknown account for {agent}: {id}"));
            }
            return Ok((None, vec![]));
        }
    };
    let accounts = list(support, home);
    let found = match account {
        Some(id) => accounts
            .iter()
            .find(|a| a.id == id && a.agent == agent)
            .ok_or_else(|| format!("unknown account for {agent}: {id}"))?,
        None => accounts
            .iter()
            .find(|a| a.agent == agent && a.is_default)
            .ok_or_else(|| format!("no default account for {agent}"))?,
    };
    let env = if found.builtin {
        vec![]
    } else {
        vec![(var.into(), found.dir.clone())]
    };
    Ok((Some(found.id.clone()), env))
}

/// Variables to set for a session of `agent` on account `account` (None: the
/// agent's default account). The built-in account sets none.
/// Unknown or wrong-agent explicit account ids return an error.
pub fn env_for(
    support: &Path,
    home: &Path,
    agent: &str,
    account: Option<&str>,
) -> Result<Vec<(String, String)>, String> {
    let (id, vars) = resolve_env(support, home, agent, account)?;
    if vars.iter().any(|(k, _)| k == "DESK_API_ACCOUNT") {
        api_keys::process_env(support, id.as_deref().ok_or("Nieznane konto API.")?, agent)
    } else { Ok(vars) }
}

/// 5 h / 7 d limits of the accounts that have a reading. `agents` filters (like `usage::usage`).
pub fn usage(support: &Path, home: &Path, state_dir: &Path, agents: &[String]) -> Vec<AccountUsage> {
    report(support, home, state_dir, agents).into_iter().map(|r| r.usage).filter(|u| !u.windows.is_empty()).collect()
}

/// Every account of `agents`, also one without a reading, which says why.
pub fn report(support: &Path, home: &Path, state_dir: &Path, agents: &[String]) -> Vec<AccountReport> {
    use crate::usage::Problem;
    let store = load_strict(support).unwrap_or_default();
    let mut about = HashMap::new();
    let mut readings = accounts_from_store(&store, support, home)
        .into_iter()
        .filter(|a| a.api_provider.is_none() && agents.contains(&a.agent))
        .map(|a| {
            let read = crate::usage::account_usage(&a.agent, Path::new(&a.dir), a.builtin, state_dir, home);
            if a.agent == "claude" && let Some(answer) = crate::usage::claude_answer(Path::new(&a.dir), a.builtin, home) {
                let at = answer.at as i64;
                crate::spent::measured(support, &a.agent, &a.id, at, |s| answer.has_room(&s.label, s.model.as_deref()));
                if answer.has_room("7d", None) { crate::routing_runtime::has_room(&a.agent, &a.id, a.is_default, at); }
            }
            let signs_in = matches!(read.problem, Some(Problem::SignedOut | Problem::Expired | Problem::Unavailable | Problem::NoReading));
            about.insert((a.agent.clone(), a.id.clone()), (read.checked_at, read.problem, signs_in.then(|| login_command(&a))));
            AccountUsage { account_id: a.id, agent: a.agent, windows: read.windows }
        })
        .collect::<Vec<_>>();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d|d.as_secs());
    if crate::usage::history::record(support, &readings, now).is_err() { eprintln!("Nie można zapisać historii limitów."); }
    // The history holds what was measured; an account that just refused to work is full whatever was measured before.
    let all = accounts_from_store(&store, support, home);
    crate::spent::overlay(&mut readings, &crate::spent::current(support), agents, |s| all.iter().any(|a| a.id == s.account));
    readings
        .into_iter()
        .map(|usage| {
            let (checked_at, problem, login_command) = about.remove(&(usage.agent.clone(), usage.account_id.clone())).unwrap_or_default();
            AccountReport { usage, checked_at, problem, login_command }
        })
        .collect()
}

fn opencode_file(support: &Path) -> PathBuf {
    support.join("opencode").join("opencode.json")
}

fn manifest_path(support: &Path) -> PathBuf {
    support.join("sync-manifest.json")
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct ManagedSkill {
    source: String,
    fingerprint: String,
    symlink: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct SyncManifest {
    /// normalized target config file -> Desk-managed MCP server names.
    #[serde(default)]
    mcp_targets: BTreeMap<String, BTreeSet<String>>,
    /// normalized skills directory -> folder name -> managed skill metadata.
    #[serde(default)]
    skill_targets: BTreeMap<String, BTreeMap<String, ManagedSkill>>,
}

/// Explicit selection for `sync_shared_selected`. Default syncs global MCP
/// servers only to all managed Codex/Gemini accounts and the shared OpenCode config.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncSelection {
    /// Project-scoped MCP server ids (`"<name>::<project_path>"`) explicitly opted in.
    pub project_mcp_ids: Vec<String>,
    /// Destination managed account ids (`None` = all managed Codex/Gemini accounts).
    pub account_ids: Option<Vec<String>>,
    /// Whether to update `<support>/opencode/opencode.json`.
    pub include_opencode: bool,
}

impl SyncSelection {
    pub fn global_only() -> Self {
        Self {
            project_mcp_ids: Vec::new(),
            account_ids: None,
            include_opencode: true,
        }
    }
}

impl Default for SyncSelection {
    fn default() -> Self {
        Self::global_only()
    }
}

pub(crate) fn normalize_key(path: &Path) -> String {
    if let Ok(c) = std::fs::canonicalize(path) {
        return c.display().to_string();
    }
    let mut missing = Vec::new();
    let mut cur = path;
    while let (Some(parent), Some(name)) = (cur.parent(), cur.file_name()) {
        missing.push(name);
        if let Ok(cp) = std::fs::canonicalize(parent) {
            let mut out = cp;
            for part in missing.into_iter().rev() {
                out.push(part);
            }
            return out.display().to_string();
        }
        cur = parent;
    }
    path.display().to_string()
}

fn load_manifest(support: &Path) -> Result<SyncManifest, String> {
    let path = manifest_path(support);
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(SyncManifest::default()),
        Err(e) => return Err(format!("read {}: {e}", path.display())),
    };
    serde_json::from_str(&text).map_err(|e| format!("invalid {}: {e}", path.display()))
}

fn save_manifest(support: &Path, manifest: &SyncManifest) -> Result<(), String> {
    let text = serde_json::to_string_pretty(manifest).map_err(|e| e.to_string())?;
    write_atomic(&manifest_path(support), text.as_bytes())
}

pub(crate) fn read_optional_text(path: &Path) -> Result<String, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("read {}: {e}", path.display())),
    }
}

pub(crate) fn read_json_object(path: &Path) -> Result<serde_json::Map<String, Value>, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(serde_json::Map::new()),
        Err(e) => return Err(format!("read {}: {e}", path.display())),
    };
    if text.trim().is_empty() {
        return Err(format!("refusing to overwrite empty or invalid JSON in {}", path.display()));
    }
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err(format!("refusing to overwrite non-object JSON in {}", path.display())),
        Err(e) => Err(format!("refusing to overwrite invalid JSON in {}: {e}", path.display())),
    }
}

pub(crate) fn write_json(path: &Path, v: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(v).map_err(|e| e.to_string())?;
    write_atomic(path, text.as_bytes())
}

/// Prepare a JSON merge that preserves unrelated keys/servers, rejects malformed
/// existing files, and removes previously Desk-owned entries no longer present.
pub(crate) fn prepare_json_merge(
    path: &Path,
    mut root: serde_json::Map<String, Value>,
    section: &str,
    servers: &Value,
    prev_managed: &BTreeSet<String>,
) -> Result<(Value, BTreeSet<String>), String> {
    if let Some(existing) = root.get(section) {
        if !existing.is_object() {
            return Err(format!(
                "refusing to overwrite non-object '{section}' in {}",
                path.display()
            ));
        }
    }
    let new_map = servers
        .as_object()
        .ok_or_else(|| format!("expected object for '{section}'"))?;
    let new_keys: BTreeSet<String> = new_map.keys().cloned().collect();
    let entry = root
        .entry(section.to_string())
        .or_insert_with(|| Value::Object(serde_json::Map::new()));
    let obj = entry
        .as_object_mut()
        .ok_or_else(|| format!("'{section}' is not an object"))?;
    for old_key in prev_managed {
        if !new_keys.contains(old_key) {
            obj.remove(old_key);
        }
    }
    for (k, v) in new_map {
        obj.insert(k.clone(), v.clone());
    }
    Ok((Value::Object(root), new_keys))
}

const BEGIN: &str = "# >>> desk managed mcp servers (from Claude; edits here are overwritten)";
const END: &str = "# <<< desk managed mcp servers";

/// `text` with the named Desk marker block replaced by `block` (appended when
/// absent, removed when `block` is empty). Refuses unbalanced or duplicated markers.
pub(crate) fn replace_named_block(
    text: &str,
    block: &str,
    begin: &str,
    end: &str,
) -> Result<String, String> {
    let begin_first = text.find(begin);
    let begin_last = text.rfind(begin);
    let end_first = text.find(end);
    let end_last = text.rfind(end);
    if begin_first != begin_last || end_first != end_last {
        return Err("refusing to update config.toml: duplicated desk managed mcp markers".into());
    }
    let wrapped = format!("{begin}\n{block}{end}\n");
    match (begin_first, end_first) {
        (Some(a), Some(b)) if a < b => {
            let after = text[b + end.len()..].trim_start_matches('\n');
            if block.is_empty() {
                let before = &text[..a];
                if after.is_empty() {
                    let trimmed = before.trim_end();
                    if trimmed.is_empty() {
                        Ok(String::new())
                    } else {
                        Ok(format!("{trimmed}\n"))
                    }
                } else {
                    Ok(format!("{before}{after}"))
                }
            } else {
                Ok(format!("{}{wrapped}{after}", &text[..a]))
            }
        }
        (None, None) => {
            if block.is_empty() {
                Ok(text.to_string())
            } else if text.trim().is_empty() {
                Ok(wrapped)
            } else {
                Ok(format!("{}\n\n{wrapped}", text.trim_end()))
            }
        }
        _ => Err("refusing to update config.toml: unbalanced desk managed mcp markers".into()),
    }
}

/// `text` with the Desk block replaced by `block` (appended when absent,
/// removed when `block` is empty). Refuses unbalanced or duplicated markers.
fn replace_block(text: &str, block: &str, markers: (&str, &str)) -> Result<String, String> {
    replace_named_block(text, block, markers.0, markers.1)
}

/// Stage every merge before writing any file. Only shared sync owns a
/// manifest and can prune previously managed keys.
#[derive(Default)]
struct McpEdits {
    toml: Vec<(PathBuf, String)>,
    json: Vec<(PathBuf, Value, BTreeSet<String>)>,
}

impl McpEdits {
    fn json(
        &mut self,
        path: &Path,
        root: serde_json::Map<String, Value>,
        section: &str,
        servers: &Value,
        manifest: Option<&SyncManifest>,
    ) -> Result<(), String> {
        let empty = BTreeSet::new();
        let prev = manifest.and_then(|m| m.mcp_targets.get(&normalize_key(path))).unwrap_or(&empty);
        let (root, keys) = prepare_json_merge(path, root, section, servers, prev)?;
        self.json.push((path.to_owned(), root, keys));
        Ok(())
    }

    fn commit(self, manifest: Option<&mut SyncManifest>) -> Result<Vec<String>, String> {
        self.commit_with(manifest, write_atomic)
    }

    fn commit_with(
        self,
        mut manifest: Option<&mut SyncManifest>,
        mut write_fn: impl FnMut(&Path, &[u8]) -> Result<(), String>,
    ) -> Result<Vec<String>, String> {
        // Serialize every JSON payload up front before modifying any file.
        let mut writes: Vec<(PathBuf, Vec<u8>, Option<BTreeSet<String>>)> =
            Vec::with_capacity(self.toml.len() + self.json.len());
        for (f, content) in self.toml {
            writes.push((f, content.into_bytes(), None));
        }
        for (f, root, keys) in self.json {
            let text = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
            writes.push((f, text.into_bytes(), Some(keys)));
        }
        // Snapshot prior contents so a mid-commit write failure rolls back all earlier files.
        let mut backups: Vec<Option<Vec<u8>>> = Vec::with_capacity(writes.len());
        for (f, _, _) in &writes {
            let prev = match std::fs::read(f) {
                Ok(bytes) => Some(bytes),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(e) => return Err(format!("read {}: {e}", f.display())),
            };
            backups.push(prev);
        }
        let mut applied: Vec<(PathBuf, Option<Vec<u8>>)> = Vec::new();
        let mut targets = Vec::with_capacity(writes.len());
        let mut manifest_updates: Vec<(String, BTreeSet<String>)> = Vec::new();
        for ((f, bytes, keys), prev) in writes.into_iter().zip(backups.into_iter()) {
            if let Err(e) = write_fn(&f, &bytes) {
                for (old_path, old_bytes) in applied.into_iter().rev() {
                    match old_bytes {
                        Some(data) => {
                            let _ = write_atomic(&old_path, &data);
                        }
                        None => {
                            let _ = std::fs::remove_file(&old_path);
                        }
                    }
                }
                return Err(e);
            }
            if let Some(k) = keys {
                manifest_updates.push((normalize_key(&f), k));
            }
            targets.push(f.display().to_string());
            applied.push((f, prev));
        }
        if let Some(m) = manifest.as_deref_mut() {
            for (k, v) in manifest_updates {
                m.mcp_targets.insert(k, v);
            }
        }
        Ok(targets)
    }
}

fn fnv_update(h: &mut u64, prime: u64, bytes: &[u8]) {
    for b in bytes {
        *h = (*h ^ u64::from(*b)).wrapping_mul(prime);
    }
}

/// Deterministic content fingerprint of a skill directory tree (used to detect
/// updates when falling back to copied directories on Windows).
fn dir_fingerprint(dir: &Path) -> Result<String, String> {
    fn walk(
        base: &Path,
        cur: &Path,
        depth: usize,
        h1: &mut u64,
        h2: &mut u64,
    ) -> Result<(), String> {
        if depth == 0 {
            return Ok(());
        }
        let mut entries: Vec<std::fs::DirEntry> = std::fs::read_dir(cur)
            .map_err(|e| format!("read {}: {e}", cur.display()))?
            .collect::<std::io::Result<Vec<_>>>()
            .map_err(|e| format!("read {}: {e}", cur.display()))?;
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let path = e.path();
            let ft = e
                .file_type()
                .map_err(|err| format!("stat {}: {err}", path.display()))?;
            let rel = path
                .strip_prefix(base)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            if ft.is_dir() {
                fnv_update(h1, 0x100000001b3, b"d");
                fnv_update(h2, 0x00000100000001b3, b"d");
                fnv_update(h1, 0x100000001b3, rel.as_bytes());
                fnv_update(h2, 0x00000100000001b3, rel.as_bytes());
                fnv_update(h1, 0x100000001b3, &[0]);
                fnv_update(h2, 0x00000100000001b3, &[0]);
                walk(base, &path, depth - 1, h1, h2)?;
            } else if ft.is_file() {
                let bytes = std::fs::read(&path)
                    .map_err(|err| format!("read {}: {err}", path.display()))?;
                fnv_update(h1, 0x100000001b3, b"f");
                fnv_update(h2, 0x00000100000001b3, b"f");
                fnv_update(h1, 0x100000001b3, rel.as_bytes());
                fnv_update(h2, 0x00000100000001b3, rel.as_bytes());
                fnv_update(h1, 0x100000001b3, &(bytes.len() as u64).to_le_bytes());
                fnv_update(h2, 0x00000100000001b3, &(bytes.len() as u64).to_le_bytes());
                fnv_update(h1, 0x100000001b3, &bytes);
                fnv_update(h2, 0x00000100000001b3, &bytes);
            } else if ft.is_symlink() {
                let target = std::fs::read_link(&path)
                    .map(|t| t.to_string_lossy().into_owned())
                    .unwrap_or_default();
                fnv_update(h1, 0x100000001b3, b"l");
                fnv_update(h2, 0x00000100000001b3, b"l");
                fnv_update(h1, 0x100000001b3, rel.as_bytes());
                fnv_update(h2, 0x00000100000001b3, rel.as_bytes());
                fnv_update(h1, 0x100000001b3, target.as_bytes());
                fnv_update(h2, 0x00000100000001b3, target.as_bytes());
            }
        }
        Ok(())
    }
    let mut h1 = 0xcbf29ce484222325u64;
    let mut h2 = 0x84222325cbf29ce4u64;
    walk(dir, dir, 32, &mut h1, &mut h2)?;
    Ok(format!("{h1:016x}{h2:016x}"))
}

fn copy_dir_contents(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ft = entry.file_type()?;
        let to = dst.join(entry.file_name());
        if ft.is_dir() {
            copy_dir_contents(&entry.path(), &to)?;
        } else if ft.is_file() {
            std::fs::copy(entry.path(), &to)?;
        }
    }
    Ok(())
}

/// Replace `dst` with a fresh copy of `src` by staging into a sibling temp
/// directory and swapping via rename (restoring the previous copy on error).
fn copy_dir_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    let parent = dst
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let name = dst
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("skill");
    let pid = std::process::id();
    let nonce: u64 = rand::random();
    let tmp = parent.join(format!(".{name}.{pid}.{nonce:016x}.tmp"));
    let bak = parent.join(format!(".{name}.{pid}.{nonce:016x}.bak"));
    if let Err(e) = copy_dir_contents(src, &tmp) {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(e);
    }
    let had_dst = dst.symlink_metadata().is_ok();
    if had_dst {
        if let Err(e) = std::fs::rename(dst, &bak) {
            let _ = std::fs::remove_dir_all(&tmp);
            return Err(e);
        }
    }
    if let Err(e) = std::fs::rename(&tmp, dst) {
        if had_dst {
            let _ = std::fs::rename(&bak, dst);
        }
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(e);
    }
    if had_dst {
        let _ = std::fs::remove_dir_all(&bak);
    }
    Ok(())
}

#[cfg(unix)]
fn create_symlink(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(src, dst)
}

#[cfg(not(unix))]
fn create_symlink(_src: &Path, _dst: &Path) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "symlinks disabled on this platform",
    ))
}

/// Synchronize one skill directory. Returns `Some(ManagedSkill)` when the
/// destination is Desk-managed, or `None` when an unrelated user-created
/// directory already occupied `dst` and was preserved untouched.
fn sync_skill_entry(
    src: &Path,
    dst: &Path,
    prev: Option<&ManagedSkill>,
    use_symlink: bool,
) -> Result<Option<ManagedSkill>, String> {
    let source_str = src.display().to_string();
    let meta = match dst.symlink_metadata() {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if use_symlink {
                create_symlink(src, dst).map_err(|e| e.to_string())?;
                return Ok(Some(ManagedSkill {
                    source: source_str,
                    fingerprint: String::new(),
                    symlink: true,
                }));
            }
            let fingerprint = dir_fingerprint(src)?;
            copy_dir_replace(src, dst).map_err(|e| e.to_string())?;
            return Ok(Some(ManagedSkill {
                source: source_str,
                fingerprint,
                symlink: false,
            }));
        }
        Err(e) => return Err(format!("stat {}: {e}", dst.display())),
    };
    // Never overwrite or adopt an entry that Desk did not create.
    let Some(existing) = prev else {
        return Ok(None);
    };
    if use_symlink {
        let ft = meta.file_type();
        if existing.symlink && ft.is_symlink() {
            if std::fs::read_link(dst).ok().as_deref() != Some(src) {
                std::fs::remove_file(dst).map_err(|e| e.to_string())?;
                create_symlink(src, dst).map_err(|e| e.to_string())?;
            }
            return Ok(Some(ManagedSkill {
                source: source_str,
                fingerprint: String::new(),
                symlink: true,
            }));
        }
        return Ok(Some(existing.clone()));
    }
    let fingerprint = dir_fingerprint(src)?;
    if existing.symlink || existing.source != source_str || existing.fingerprint != fingerprint {
        copy_dir_replace(src, dst).map_err(|e| e.to_string())?;
    }
    Ok(Some(ManagedSkill {
        source: source_str,
        fingerprint,
        symlink: false,
    }))
}

fn remove_managed_skill(dst: &Path, managed: &ManagedSkill) -> Result<(), String> {
    let Ok(meta) = dst.symlink_metadata() else {
        return Ok(());
    };
    let ft = meta.file_type();
    if managed.symlink && ft.is_symlink() {
        std::fs::remove_file(dst).map_err(|e| e.to_string())?;
    } else if !managed.symlink && ft.is_dir() {
        std::fs::remove_dir_all(dst).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn select_mcp_specs(all: Vec<McpSpec>, selection: &SyncSelection) -> Result<Vec<McpSpec>, String> {
    if !selection.project_mcp_ids.is_empty() {
        if selection.account_ids.is_none() {
            return Err(
                "selecting project-scoped MCP servers requires explicit destination account_ids"
                    .into(),
            );
        }
        if selection.include_opencode {
            return Err(
                "project-scoped MCP servers cannot be written to the shared OpenCode config".into(),
            );
        }
    }
    let mut selected_project: Vec<McpSpec> = Vec::new();
    let mut selected_names: HashSet<String> = HashSet::new();
    let mut requested: BTreeSet<&str> = BTreeSet::new();
    for id in &selection.project_mcp_ids {
        if !requested.insert(id.as_str()) {
            continue;
        }
        let spec = all
            .iter()
            .find(|s| !s.is_global() && s.id() == *id)
            .ok_or_else(|| format!("unknown project MCP server: {id}"))?;
        if !selected_names.insert(spec.name.clone()) {
            return Err(format!(
                "multiple selected project MCP servers share the name \"{}\"",
                spec.name
            ));
        }
        selected_project.push(spec.clone());
    }
    let mut out: Vec<McpSpec> = all
        .into_iter()
        .filter(|s| s.is_global() && !selected_names.contains(&s.name))
        .collect();
    out.extend(selected_project);
    Ok(out)
}

/// Share Claude's global MCP servers and skills with the other agents. Writes
/// only Desk-managed places: the folder of every Desk Codex/Gemini account and
/// `<support>/opencode/opencode.json`. Never touches Claude's files, a
/// built-in account's folder, or project-scoped MCP servers.
pub fn sync_shared(
    support: &Path,
    home: &Path,
    project_paths: &[String],
) -> Result<SyncReport, String> {
    sync_shared_selected(support, home, project_paths, &SyncSelection::global_only())
}

/// Like `sync_shared`, with explicit selection of project-scoped MCP servers
/// and destination managed accounts.
pub fn sync_shared_selected(
    support: &Path,
    home: &Path,
    project_paths: &[String],
    selection: &SyncSelection,
) -> Result<SyncReport, String> {
    with_store_lock(support, "accounts.json", || {
        let store = load_strict(support)?;
        let mut manifest = load_manifest(support)?;
        let all_specs: Vec<McpSpec> = claude_import::read_mcp_specs(home, project_paths);
        // The browser has its own lifecycle and Codex block. Sync must not
        // duplicate it or implicitly grant access to other accounts.
        let mut servers = select_mcp_specs(all_specs, selection)?;
        servers.retain(|s| !browser_mcp::is_browser_spec(s));
        // Fail closed before touching any destination file.
        let codex_toml = claude_import::try_to_codex_toml(&servers)?;
        let gemini_json = claude_import::try_to_gemini_json(&servers)?;
        let opencode_json = claude_import::try_to_opencode_json(&servers)?;

        let all_managed: Vec<Account> = accounts_from_store(&store, support, home)
            .into_iter()
            .filter(|a| !a.builtin && (a.agent == "codex" || a.agent == "gemini"))
            .collect();
        let destinations: Vec<Account> = match &selection.account_ids {
            Some(ids) => {
                let mut chosen = Vec::new();
                let mut seen = HashSet::new();
                for id in ids {
                    if !seen.insert(id.as_str()) {
                        continue;
                    }
                    let acct = all_managed
                        .iter()
                        .find(|a| a.id == *id)
                        .ok_or_else(|| format!("unknown managed destination account: {id}"))?;
                    chosen.push(acct.clone());
                }
                chosen
            }
            None => all_managed,
        };

        // Preflight every config file read/merge before writing any file.
        let mut edits = McpEdits::default();
        let mut codex_skill_dirs: Vec<PathBuf> = Vec::new();

        for a in &destinations {
            let dir = PathBuf::from(&a.dir);
            match a.agent.as_str() {
                "codex" => {
                    let f = dir.join("config.toml");
                    let old = read_optional_text(&f)?;
                    let next = replace_block(&old, &codex_toml, (BEGIN, END))?;
                    edits.toml.push((f, next));
                    codex_skill_dirs.push(dir.join("skills"));
                }
                "gemini" => {
                    let f = dir.join(".gemini").join("settings.json");
                    edits.json(&f, read_json_object(&f)?, "mcpServers", &gemini_json, Some(&manifest))?;
                }
                _ => {}
            }
        }
        if selection.include_opencode {
            let f = opencode_file(support);
            edits.json(&f, read_json_object(&f)?, "mcp", &opencode_json, Some(&manifest))?;
        }

        let summary = claude_import::discover_all(home, project_paths);
        let global_skills: Vec<_> = summary
            .skills
            .iter()
            .filter(|s| s.project_path.is_none())
            .collect();

        let mut targets = edits.commit(Some(&mut manifest))?;

        let use_symlink = cfg!(unix);
        for skills_dir in codex_skill_dirs {
            std::fs::create_dir_all(&skills_dir).map_err(|e| e.to_string())?;
            let dir_key = normalize_key(&skills_dir);
            let prev_skills = manifest
                .skill_targets
                .get(&dir_key)
                .cloned()
                .unwrap_or_default();
            let mut next_skills: BTreeMap<String, ManagedSkill> = BTreeMap::new();
            for s in &global_skills {
                let Some(src) = Path::new(&s.path).parent() else {
                    continue;
                };
                let Some(folder_name) = src
                    .file_name()
                    .and_then(|n| n.to_str())
                    .filter(|n| !n.is_empty())
                else {
                    continue;
                };
                let dst = skills_dir.join(folder_name);
                if let Some(managed) = sync_skill_entry(
                    src,
                    &dst,
                    prev_skills.get(folder_name),
                    use_symlink,
                )? {
                    next_skills.insert(folder_name.to_string(), managed);
                }
            }
            for (old_name, old_meta) in &prev_skills {
                if !next_skills.contains_key(old_name) {
                    remove_managed_skill(&skills_dir.join(old_name), old_meta)?;
                }
            }
            manifest.skill_targets.insert(dir_key, next_skills);
            targets.push(skills_dir.display().to_string());
        }

        save_manifest(support, &manifest)?;
        Ok(SyncReport {
            mcp_servers: servers.len(),
            skills: global_skills.len(),
            targets,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn classic_metadata_imports_once_without_reading_account_directories() {
        let t = tempdir().unwrap();
        let support = t.path().join("support");
        let home = t.path().join("home");
        std::fs::create_dir_all(&support).unwrap();
        let external = t.path().join("Konto testowe łódź");
        let old = serde_json::json!({
            "claudeAccounts": [
                {"id":"main", "name":"Konto domowe test", "dir":""},
                {"id":"studio", "name":"Studio test", "dir":external}
            ],
            "tileAccounts": {"/fixture/project":"studio"},
            "projectAccounts": {"/fixture/project":"main"}
        }).to_string();
        std::fs::write(support.join("layout.json"), &old).unwrap();
        let mut layout = crate::layout::load_for_startup(&support).unwrap();
        let accounts = list(&support, &home);
        assert_eq!(accounts.iter().filter(|a| a.agent == "claude").count(), 2);
        assert_eq!(accounts[0].name, "Konto domowe test");
        let extra = accounts.iter().find(|a| a.id == "studio").unwrap();
        assert_eq!(extra.dir, external.to_string_lossy());
        assert!(!external.exists(), "import must not create or inspect account contents");
        assert_eq!(env_for(&support, &home, "claude", Some("studio")).unwrap(),
            vec![("CLAUDE_CONFIG_DIR".into(), external.to_string_lossy().into_owned())]);
        assert!(env_for(&support, &home, "claude", Some("claude-default")).unwrap().is_empty());
        let json = serde_json::to_value(&layout).unwrap();
        assert_eq!(json["tileAccounts"]["/fixture/project"], "studio");
        assert_eq!(json["projectAccounts"]["/fixture/project"], "claude-default");
        rename(&support, "studio", "Nowa nazwa test").unwrap();
        layout.autostart = vec!["/later-edit".into()];
        crate::layout::save(&crate::layout::desk2_path(&support), &layout).unwrap();
        let second = crate::layout::load_for_startup(&support).unwrap();
        assert_eq!(second.autostart, ["/later-edit"]);
        assert!(list(&support, &home).iter().any(|a| a.name == "Nowa nazwa test"));
        assert_eq!(std::fs::read_to_string(support.join("layout.json")).unwrap(), old);
    }

    #[test]
    fn lists_builtin_accounts_then_adds_renames_and_removes_to_trash() {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("support"), t.path().join("home"));
        let l = list(&support, &home);
        assert_eq!(l.len(), 4);
        assert!(l.iter().all(|a| a.builtin && a.is_default));
        assert_eq!(l[0].dir, home.join(".claude").display().to_string());

        let added = add(&support, &home, "claude", "Praca").unwrap();
        assert_eq!(added.account.id, "claude-praca");
        assert!(Path::new(&added.account.dir).is_dir());
        assert!(added.login_command.contains("CLAUDE_CONFIG_DIR") && added.login_command.ends_with("claude auth login"));
        assert_eq!(add(&support, &home, "claude", "Praca").unwrap().account.id, "claude-praca-2");
        assert!(add(&support, &home, "grok", "x").is_err());
        assert!(add(&support, &home, "claude", "  ").is_err());

        rename(&support, "claude-praca", "Biuro").unwrap();
        assert!(list(&support, &home).iter().any(|a| a.name == "Biuro"));
        assert!(rename(&support, "claude-default", "x").is_err());

        std::fs::write(Path::new(&added.account.dir).join("marker"), "x").unwrap();
        let trashed = remove(&support, "claude-praca").unwrap();
        assert!(!Path::new(&added.account.dir).exists());
        assert!(trashed.join("marker").is_file());
        assert!(remove(&support, "claude-default").is_err());
        assert_eq!(list(&support, &home).len(), 5);
    }

    #[test]
    fn default_account_per_agent() {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("s"), t.path().join("h"));
        add(&support, &home, "codex", "Drugie").unwrap();
        set_default(&support, "codex-drugie").unwrap();
        let l = list(&support, &home);
        assert!(l.iter().find(|a| a.id == "codex-drugie").unwrap().is_default);
        assert!(!l.iter().find(|a| a.id == "codex-default").unwrap().is_default);
        assert!(l.iter().find(|a| a.id == "claude-default").unwrap().is_default);
        // Removing the default account falls back to the built-in one.
        remove(&support, "codex-drugie").unwrap();
        assert!(list(&support, &home).iter().find(|a| a.id == "codex-default").unwrap().is_default);
        set_default(&support, "codex-default").unwrap();
        assert!(set_default(&support, "nope").is_err());
    }

    #[test]
    fn env_per_account() {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("s"), t.path().join("h"));
        // No account: today's behaviour, nothing set.
        assert!(env_for(&support, &home, "claude", None).unwrap().is_empty());
        assert!(env_for(&support, &home, "claude", Some("claude-default")).unwrap().is_empty());
        let c = add(&support, &home, "claude", "B").unwrap().account;
        let x = add(&support, &home, "codex", "B").unwrap().account;
        let g = add(&support, &home, "gemini", "B").unwrap().account;
        assert_eq!(
            env_for(&support, &home, "claude", Some(&c.id)).unwrap(),
            vec![("CLAUDE_CONFIG_DIR".to_string(), c.dir.clone())]
        );
        assert_eq!(
            env_for(&support, &home, "codex", Some(&x.id)).unwrap(),
            vec![("CODEX_HOME".to_string(), x.dir.clone())]
        );
        assert_eq!(env_for(&support, &home, "gemini", Some(&g.id)).unwrap()[0].0, "GEMINI_CLI_HOME");
        // An account of another agent, unknown id, or account on an unsupported agent is rejected.
        assert!(env_for(&support, &home, "codex", Some(&c.id)).is_err());
        assert!(env_for(&support, &home, "claude", Some("claude-missing")).is_err());
        assert!(env_for(&support, &home, "shell", Some("claude-default")).is_err());
        assert!(env_for(&support, &home, "opencode", Some("claude-default")).is_err());
        set_default(&support, &c.id).unwrap();
        assert_eq!(env_for(&support, &home, "claude", None).unwrap()[0].1, c.dir);
        assert_eq!(resolve_env(&support, &home, "claude", None).unwrap().0, Some(c.id));
        assert!(env_for(&support, &home, "shell", None).unwrap().is_empty());
    }

    #[test]
    fn usage_is_read_per_account_folder() {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("s"), t.path().join("h"));
        let a = add(&support, &home, "codex", "Dwa").unwrap().account;
        let day = Path::new(&a.dir).join("sessions/2026/10/25");
        std::fs::create_dir_all(&day).unwrap();
        let line = serde_json::json!({"payload": {"rate_limits":
            {"primary": {"used_percent": 61.0, "window_minutes": 300, "resets_at": u64::MAX / 2}}}});
        std::fs::write(day.join("rollout-a.jsonl"), format!("{line}\n")).unwrap();
        let u = usage(&support, &home, &t.path().join("state"), &["codex".into()]);
        assert_eq!(u.len(), 1);
        assert_eq!(u[0].account_id, a.id);
        assert_eq!(u[0].windows[0].used_percent, 61.0);
        let persisted = std::fs::read_to_string(support.join("usage-history.json")).unwrap();
        let samples: Vec<crate::usage::history::Sample> = serde_json::from_str(&persisted).unwrap();
        assert_eq!(samples[0].account_id, a.id);
        assert_eq!(samples[0].used_percent, 61.0);
    }

    #[test]
    fn a_remembered_limit_ends_when_the_account_shows_room() {
        use crate::usage::fake;
        let t = tempdir().unwrap();
        let (support, home, state) = (t.path().join("s"), t.path().join("h"), t.path().join("state"));
        std::fs::create_dir_all(&support).unwrap();
        fake::login(&home.join(".claude"));
        let week = fake::clock() + 4 * 86_400;
        let account = |used: f64| fake::answer(Some(serde_json::json!({
            "five_hour": {"utilization": 1.0, "resets_at": fake::iso(week - 80 * 3600)},
            "seven_day": {"utilization": used, "resets_at": fake::iso(week)},
            "seven_day_opus": {"utilization": 100.0, "resets_at": fake::iso(week)}})));
        let week_used = || usage(&support, &home, &state, &["claude".into()])[0].windows.iter().find(|w| w.label == "7d").unwrap().used_percent;
        let stop = |said: &str| {
            let at = chrono::DateTime::from_timestamp(fake::clock() as i64, 0).unwrap().with_timezone(&chrono::Local);
            crate::spent::note(&support, "claude", "claude-default", said, at, None).unwrap()
        };
        let kept = || crate::spent::current(&support).into_iter().map(|s| s.key()).collect::<Vec<_>>();

        account(98.0);
        assert_eq!(week_used(), 98.0);
        fake::wait(60);
        stop("You've hit your weekly limit · resets in 3 days");
        stop("You've hit your Opus limit · resets in 3 days");
        assert_eq!(week_used(), 100.0, "the answer is older than the stop");
        account(100.0);
        fake::wait(300);
        assert_eq!((week_used(), kept().len()), (100.0, 2), "no room");
        fake::answer(None);
        fake::wait(300);
        assert_eq!((week_used(), kept().len()), (100.0, 2), "a failed question says nothing");
        account(2.0);
        fake::wait(300);
        assert_eq!(week_used(), 2.0);
        assert_eq!(kept(), ["account:claude-default/opus"], "the limit of one model is measured by itself");
    }

    #[test]
    fn sync_writes_only_managed_places_and_keeps_secrets_out() {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("s"), t.path().join("h"));
        std::fs::create_dir_all(home.join(".claude/skills/db")).unwrap();
        std::fs::write(home.join(".claude/skills/db/SKILL.md"), "---\nname: db\ndescription: d\n---\n").unwrap();
        let claude_json = r#"{"mcpServers":{"crm":{"command":"node","args":["a"],"env":{"TOKEN":"s3cret"}}}}"#;
        std::fs::write(home.join(".claude.json"), claude_json).unwrap();
        let x = add(&support, &home, "codex", "A").unwrap().account;
        let g = add(&support, &home, "gemini", "A").unwrap().account;
        std::fs::write(Path::new(&x.dir).join("config.toml"), "model = \"x\"\n").unwrap();

        let r = sync_shared(&support, &home, &[]).unwrap();
        assert_eq!((r.mcp_servers, r.skills), (1, 1));
        let toml = std::fs::read_to_string(Path::new(&x.dir).join("config.toml")).unwrap();
        assert!(toml.starts_with("model = \"x\"\n") && toml.contains("[mcp_servers.crm]") && !toml.contains("s3cret"));
        assert!(Path::new(&x.dir).join("skills/db/SKILL.md").is_file());
        let gj = std::fs::read_to_string(Path::new(&g.dir).join(".gemini/settings.json")).unwrap();
        assert!(gj.contains("\"$TOKEN\"") && !gj.contains("s3cret"));
        assert!(opencode_file(&support).is_file());
        // Claude's file is untouched, a second run does not duplicate the block.
        assert_eq!(std::fs::read_to_string(home.join(".claude.json")).unwrap(), claude_json);
        sync_shared(&support, &home, &[]).unwrap();
        let toml = std::fs::read_to_string(Path::new(&x.dir).join("config.toml")).unwrap();
        assert_eq!(toml.matches("[mcp_servers.crm]").count(), 1);
        // opencode picks the synced file up.
        assert_eq!(env_for(&support, &home, "opencode", None).unwrap()[0].0, "OPENCODE_CONFIG");
    }

    #[test]
    fn sync_keeps_project_mcps_scoped_unless_explicitly_selected() {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("s"), t.path().join("h"));
        let proj_a = t.path().join("proj-a");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&proj_a).unwrap();
        let proj_a_s = proj_a.display().to_string();
        std::fs::write(
            home.join(".claude.json"),
            r#"{"mcpServers":{"global-srv":{"type":"http","url":"https://g.example/mcp"}}}"#,
        )
        .unwrap();
        std::fs::write(
            proj_a.join(".mcp.json"),
            r#"{"mcpServers":{"proj-only":{"type":"http","url":"https://a.example/mcp"}}}"#,
        )
        .unwrap();
        let x_a = add(&support, &home, "codex", "ProjA").unwrap().account;
        let x_b = add(&support, &home, "codex", "ProjB").unwrap().account;
        let g_a = add(&support, &home, "gemini", "ProjA").unwrap().account;

        // Default sync only includes global MCP servers.
        let report = sync_shared(&support, &home, &[proj_a_s.clone()]).unwrap();
        assert_eq!(report.mcp_servers, 1);
        assert!(
            !std::fs::read_to_string(Path::new(&x_a.dir).join("config.toml"))
                .unwrap()
                .contains("proj-only")
        );
        assert!(
            !std::fs::read_to_string(Path::new(&g_a.dir).join(".gemini/settings.json"))
                .unwrap()
                .contains("proj-only")
        );
        assert!(
            !std::fs::read_to_string(opencode_file(&support))
                .unwrap()
                .contains("proj-only")
        );

        // Selecting a project MCP without explicit destination accounts or with opencode fails.
        let proj_id = format!("proj-only::{proj_a_s}");
        assert!(
            sync_shared_selected(
                &support,
                &home,
                &[proj_a_s.clone()],
                &SyncSelection {
                    project_mcp_ids: vec![proj_id.clone()],
                    account_ids: None,
                    include_opencode: false,
                },
            )
            .is_err()
        );
        assert!(
            sync_shared_selected(
                &support,
                &home,
                &[proj_a_s.clone()],
                &SyncSelection {
                    project_mcp_ids: vec![proj_id.clone()],
                    account_ids: Some(vec![x_a.id.clone()]),
                    include_opencode: true,
                },
            )
            .is_err()
        );

        // Explicit opt-in writes only to the selected destination account.
        sync_shared_selected(
            &support,
            &home,
            &[proj_a_s],
            &SyncSelection {
                project_mcp_ids: vec![proj_id],
                account_ids: Some(vec![x_a.id.clone()]),
                include_opencode: false,
            },
        )
        .unwrap();
        let toml_a = std::fs::read_to_string(Path::new(&x_a.dir).join("config.toml")).unwrap();
        let toml_b = std::fs::read_to_string(Path::new(&x_b.dir).join("config.toml")).unwrap();
        assert!(toml_a.contains("proj-only"));
        assert!(!toml_b.contains("proj-only"));
    }

    #[test]
    fn sync_refuses_corrupt_configs_and_reconciles_removed_managed_servers() {
        let t = tempdir().unwrap();
        let (support, home) = (t.path().join("s"), t.path().join("h"));
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(
            home.join(".claude.json"),
            r#"{"mcpServers":{"crm":{"type":"http","url":"https://crm.example/mcp"},"tmp":{"type":"http","url":"https://tmp.example/mcp"}}}"#,
        )
        .unwrap();
        let x = add(&support, &home, "codex", "A").unwrap().account;
        let g = add(&support, &home, "gemini", "A").unwrap().account;
        let g_path = Path::new(&g.dir).join(".gemini/settings.json");
        std::fs::create_dir_all(g_path.parent().unwrap()).unwrap();
        std::fs::write(
            &g_path,
            r#"{"theme":"dark","mcpServers":{"user-only":{"httpUrl":"https://user.example/mcp"}}}"#,
        )
        .unwrap();

        sync_shared(&support, &home, &[]).unwrap();
        let g_after_add: Value =
            serde_json::from_str(&std::fs::read_to_string(&g_path).unwrap()).unwrap();
        assert_eq!(g_after_add["theme"], "dark");
        assert!(g_after_add["mcpServers"].get("user-only").is_some());
        assert!(g_after_add["mcpServers"].get("crm").is_some());
        assert!(g_after_add["mcpServers"].get("tmp").is_some());

        // Remove `tmp` from Claude and re-sync: only Desk-owned `tmp` disappears.
        std::fs::write(
            home.join(".claude.json"),
            r#"{"mcpServers":{"crm":{"type":"http","url":"https://crm.example/mcp"}}}"#,
        )
        .unwrap();
        sync_shared(&support, &home, &[]).unwrap();
        let g_after_rm: Value =
            serde_json::from_str(&std::fs::read_to_string(&g_path).unwrap()).unwrap();
        assert_eq!(g_after_rm["theme"], "dark");
        assert!(g_after_rm["mcpServers"].get("user-only").is_some());
        assert!(g_after_rm["mcpServers"].get("crm").is_some());
        assert!(g_after_rm["mcpServers"].get("tmp").is_none());
        let o_after_rm: Value =
            serde_json::from_str(&std::fs::read_to_string(opencode_file(&support)).unwrap())
                .unwrap();
        assert!(o_after_rm["mcp"].get("crm").is_some());
        assert!(o_after_rm["mcp"].get("tmp").is_none());

        // Malformed Gemini settings refuse replacement and leave all files untouched.
        std::fs::write(&g_path, "{broken").unwrap();
        let prev_toml = std::fs::read_to_string(Path::new(&x.dir).join("config.toml")).unwrap();
        assert!(sync_shared(&support, &home, &[]).is_err());
        assert_eq!(std::fs::read_to_string(&g_path).unwrap(), "{broken");
        assert_eq!(
            std::fs::read_to_string(Path::new(&x.dir).join("config.toml")).unwrap(),
            prev_toml
        );

        // Unbalanced Desk markers in Codex config.toml also refuse overwrite.
        std::fs::write(&g_path, r#"{"mcpServers":{}}"#).unwrap();
        let broken_toml = format!("model = \"x\"\n{BEGIN}\n[mcp_servers.old]\n");
        std::fs::write(Path::new(&x.dir).join("config.toml"), &broken_toml).unwrap();
        assert!(sync_shared(&support, &home, &[]).is_err());
        assert_eq!(
            std::fs::read_to_string(Path::new(&x.dir).join("config.toml")).unwrap(),
            broken_toml
        );
    }

    #[test]
    fn concurrent_account_adds_do_not_lose_updates() {
        let t = tempdir().unwrap();
        let support = t.path().join("support");
        let home = t.path().join("home");
        let count = 8usize;
        std::thread::scope(|s| {
            let handles: Vec<_> = (0..count)
                .map(|i| {
                    let support = &support;
                    let home = &home;
                    s.spawn(move || add(support, home, "claude", &format!("Acct {i}")).unwrap())
                })
                .collect();
            for h in handles {
                h.join().unwrap();
            }
        });
        let accounts = list(&support, &home);
        assert_eq!(accounts.len(), 4 + count);
        for i in 0..count {
            let expected = format!("Acct {i}");
            assert!(
                accounts.iter().any(|a| a.name == expected),
                "missing {expected}"
            );
        }
        let leftovers: Vec<_> = std::fs::read_dir(&support)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn copy_skill_sync_refreshes_managed_copies_and_preserves_user_dirs() {
        let t = tempdir().unwrap();
        let src = t.path().join("src/db");
        let dst_root = t.path().join("dst");
        let dst = dst_root.join("db");
        let user_dir = dst_root.join("user-skill");
        std::fs::create_dir_all(src.join("scripts")).unwrap();
        std::fs::write(src.join("SKILL.md"), "v1").unwrap();
        std::fs::write(src.join("scripts/old.sh"), "echo old").unwrap();
        std::fs::create_dir_all(&user_dir).unwrap();
        std::fs::write(user_dir.join("SKILL.md"), "keep-me").unwrap();

        let managed = sync_skill_entry(&src, &dst, None, false).unwrap().unwrap();
        assert!(!managed.symlink);
        assert_eq!(std::fs::read_to_string(dst.join("SKILL.md")).unwrap(), "v1");
        assert!(dst.join("scripts/old.sh").is_file());

        // Pre-existing unmanaged directory is never overwritten or adopted.
        let unmanaged_src = t.path().join("src/user-skill");
        std::fs::create_dir_all(&unmanaged_src).unwrap();
        std::fs::write(unmanaged_src.join("SKILL.md"), "claude-version").unwrap();
        assert!(sync_skill_entry(&unmanaged_src, &user_dir, None, false).unwrap().is_none());
        assert_eq!(
            std::fs::read_to_string(user_dir.join("SKILL.md")).unwrap(),
            "keep-me"
        );

        // Updating source refreshes managed copy and removes stale files.
        std::fs::write(src.join("SKILL.md"), "v2").unwrap();
        std::fs::remove_file(src.join("scripts/old.sh")).unwrap();
        std::fs::write(src.join("scripts/new.sh"), "echo new").unwrap();
        let updated = sync_skill_entry(&src, &dst, Some(&managed), false).unwrap().unwrap();
        assert_ne!(updated.fingerprint, managed.fingerprint);
        assert_eq!(std::fs::read_to_string(dst.join("SKILL.md")).unwrap(), "v2");
        assert!(!dst.join("scripts/old.sh").exists());
        assert!(dst.join("scripts/new.sh").is_file());

        // Removing a managed skill removes only the managed copy.
        remove_managed_skill(&dst, &updated).unwrap();
        assert!(!dst.exists());
        assert_eq!(
            std::fs::read_to_string(user_dir.join("SKILL.md")).unwrap(),
            "keep-me"
        );
    }

    #[test]
    fn mcp_edits_commit_rolls_back_all_files_on_partial_failure() {
        let t = tempdir().unwrap();
        let existing_toml = t.path().join("config.toml");
        let new_json = t.path().join("claude.json");
        let failing_json = t.path().join("gemini.json");
        std::fs::write(&existing_toml, "model = \"orig\"\n").unwrap();

        let mut edits = McpEdits::default();
        edits.toml.push((existing_toml.clone(), "model = \"new\"\n".into()));
        edits.json.push((
            new_json.clone(),
            serde_json::json!({"mcpServers": {"a": {"command": "x"}}}),
            BTreeSet::from(["a".to_string()]),
        ));
        edits.json.push((
            failing_json.clone(),
            serde_json::json!({"mcpServers": {"b": {"command": "y"}}}),
            BTreeSet::from(["b".to_string()]),
        ));

        let mut manifest = SyncManifest::default();
        let mut calls = 0usize;
        let res = edits.commit_with(Some(&mut manifest), |path, bytes| {
            calls += 1;
            if calls == 3 {
                return Err("simulated disk full".into());
            }
            write_atomic(path, bytes)
        });
        assert!(res.is_err());
        assert_eq!(
            std::fs::read_to_string(&existing_toml).unwrap(),
            "model = \"orig\"\n"
        );
        assert!(!new_json.exists());
        assert!(!failing_json.exists());
        assert!(manifest.mcp_targets.is_empty());
    }
}
