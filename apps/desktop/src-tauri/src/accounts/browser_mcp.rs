//! The package lives under Desk's data directory. MCP entries are generated
//! for Desk tiles only, never installed into an agent's own config.

use super::write_atomic;
use crate::claude_import::{McpScope, McpSpec};
use serde::Serialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const NAME: &str = "desk-browser";
const PROFILE_PREFIX: &str = "desk-browser-";
pub(crate) const PACKAGE_NAME: &str = "chrome-devtools-mcp";
pub(crate) const PACKAGE_VERSION: &str = "1.17.0";
pub(crate) const PACKAGE: &str = "chrome-devtools-mcp@1.17.0";
const MCP_NPMRC: &str = "save-exact=true\npackage-lock=true\nfund=false\naudit=false\nignore-scripts=true\n";

/// One imported Desk profile exposed to agents as its own MCP server entry
/// that launches the matching source browser before attaching DevTools MCP.
#[derive(Debug, Clone)]
pub(crate) struct ProfileMcpTarget {
    pub id: String,
    pub exe: PathBuf,
}

/// Desk-owned prefix folder holding the pinned `chrome-devtools-mcp` install
/// and its `package-lock.json`, isolated from any agent repository's cwd.
pub(crate) fn mcp_dir(support: &Path) -> PathBuf {
    support.join("agent-browser").join("mcp")
}

/// Exact `package.json` written into `mcp_dir(support)`.
pub(crate) fn mcp_package_json() -> String {
    serde_json::to_string_pretty(&json!({
        "name": "desk-agent-browser-mcp",
        "private": true,
        "dependencies": {
            PACKAGE_NAME: PACKAGE_VERSION,
        },
    }))
    .unwrap_or_else(|_| {
        format!(
            "{{\"name\":\"desk-agent-browser-mcp\",\"private\":true,\"dependencies\":{{\"{PACKAGE_NAME}\":\"{PACKAGE_VERSION}\"}}}}"
        )
    })
}

/// Check that `<mcp_dir>/package-lock.json` exists and pins `PACKAGE_NAME` to
/// `expected_version` with an integrity hash (npm lockfile v1, v2, or v3).
pub(crate) fn lockfile_pins_version(mcp_dir: &Path, expected_version: &str) -> bool {
    let lock_path = mcp_dir.join("package-lock.json");
    let Ok(meta) = std::fs::symlink_metadata(&lock_path) else {
        return false;
    };
    if !meta.is_file() || crate::agent_browser::profiles::is_link(&meta) {
        return false;
    }
    let Ok(bytes) = std::fs::read(&lock_path) else {
        return false;
    };
    let Ok(root) = serde_json::from_slice::<Value>(&bytes) else {
        return false;
    };
    let pkg_key = format!("node_modules/{PACKAGE_NAME}");
    let entry = root
        .get("packages")
        .and_then(|p| p.get(&pkg_key))
        .or_else(|| root.get("dependencies").and_then(|d| d.get(PACKAGE_NAME)));
    entry.is_some_and(|e| {
        e["version"].as_str() == Some(expected_version)
            && e["integrity"]
                .as_str()
                .is_some_and(|s| s.starts_with("sha512-") || s.starts_with("sha256-"))
    })
}

/// Resolve the pinned package's JS entrypoint inside `<mcp_dir>/node_modules/chrome-devtools-mcp`,
/// verifying version match and rejecting symlinks or traversal outside the package root.
pub(crate) fn resolve_package_entry(mcp_dir: &Path) -> Option<PathBuf> {
    let pkg_root = mcp_dir.join("node_modules").join(PACKAGE_NAME);
    let pkg_root_canon = std::fs::canonicalize(&pkg_root).ok()?;
    let pkg_json_path = pkg_root_canon.join("package.json");
    let meta = std::fs::symlink_metadata(&pkg_json_path).ok()?;
    if !meta.is_file() || crate::agent_browser::profiles::is_link(&meta) {
        return None;
    }
    let pkg: Value = serde_json::from_slice(&std::fs::read(&pkg_json_path).ok()?).ok()?;
    if pkg["version"].as_str() != Some(PACKAGE_VERSION) {
        return None;
    }
    let bin_rel = match pkg.get("bin")? {
        Value::String(s) => s.as_str(),
        Value::Object(map) => map.get(PACKAGE_NAME).and_then(Value::as_str)?,
        _ => return None,
    };
    if bin_rel.is_empty() || Path::new(bin_rel).is_absolute() {
        return None;
    }
    let candidate = pkg_root_canon.join(bin_rel);
    let entry_canon = std::fs::canonicalize(&candidate).ok()?;
    if !entry_canon.starts_with(&pkg_root_canon) || !entry_canon.is_file() {
        return None;
    }
    Some(clean_path(entry_canon))
}

#[cfg(windows)]
fn clean_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path
    }
}

#[cfg(not(windows))]
fn clean_path(path: PathBuf) -> PathBuf {
    path
}

/// Build `(program, args)` to launch the pinned `chrome-devtools-mcp` strictly
/// from Desk's owned `mcp_dir` (never from the agent's cwd and never with `npx -y`).
/// Prefers `node <abs entry_js>` when installed; falls back to `npx --prefix <mcp_dir> --no-install`.
pub(crate) fn mcp_command_args(
    mcp_dir: &Path,
    port: u16,
    which: impl Fn(&str) -> Option<PathBuf>,
) -> (PathBuf, Vec<String>, bool) {
    let url = format!("http://127.0.0.1:{port}");
    let flags = [
        "--browserUrl".to_string(),
        url,
        "--no-usage-statistics".to_string(),
        "--no-performance-crux".to_string(),
        "--redact-network-headers".to_string(),
    ];
    if let (Some(entry), Some(node)) = (resolve_package_entry(mcp_dir), which("node")) {
        let mut args = Vec::with_capacity(1 + flags.len());
        args.push(entry.display().to_string());
        args.extend(flags);
        return (node, args, false);
    }
    let abs_prefix = std::path::absolute(mcp_dir).unwrap_or_else(|_| mcp_dir.to_path_buf());
    let mut args = vec![
        "--prefix".to_string(),
        abs_prefix.display().to_string(),
        "--no-install".to_string(),
        PACKAGE.to_string(),
    ];
    args.extend(flags);
    let npx = which("npx").unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "npx.cmd" } else { "npx" }));
    (npx, args, true)
}

/// Build a `std::process::Command` running `chrome-devtools-mcp` strictly inside
/// `mcp_dir` with sanitized npm/node environment variables.
pub(crate) fn build_mcp_command(
    mcp_dir: &Path,
    port: u16,
    which: impl Fn(&str) -> Option<PathBuf>,
) -> Result<std::process::Command, String> {
    let abs_dir = std::path::absolute(mcp_dir).map_err(|e| e.to_string())?;
    let (program, args, uses_npx) = mcp_command_args(&abs_dir, port, which);
    let mut cmd = std::process::Command::new(program);
    cmd.args(args)
        .current_dir(&abs_dir)
        .env_remove("INIT_CWD")
        .env_remove("NODE_PATH")
        .env_remove("npm_config_prefix")
        .env_remove("npm_config_local_prefix");
    if uses_npx {
        cmd.env("npm_config_userconfig", abs_dir.join(".npmrc"))
            .env("npm_config_offline", "true")
            .env("npm_config_ignore_scripts", "true");
    }
    Ok(cmd)
}

/// Install `chrome-devtools-mcp@1.17.0` into `<support>/agent-browser/mcp` with
/// a lockfile and integrity hashes, ignoring lifecycle scripts.
pub(crate) fn ensure_mcp_installed(support: &Path) -> Result<PathBuf, String> {
    let dir = crate::agent_browser::profiles::ensure_agent_browser_path(support, &["mcp"])
        .map_err(|e| {
            tr!(
                format!("Nie można utworzyć katalogu MCP Desk. {e}"),
                format!("Cannot create Desk's MCP directory. {e}")
            )
        })?;
    let pkg_path = dir.join("package.json");
    let want_pkg = mcp_package_json();
    if std::fs::read_to_string(&pkg_path).ok().as_deref() != Some(want_pkg.as_str()) {
        write_atomic(&pkg_path, want_pkg.as_bytes())?;
    }
    let npmrc_path = dir.join(".npmrc");
    if std::fs::read_to_string(&npmrc_path).ok().as_deref() != Some(MCP_NPMRC) {
        write_atomic(&npmrc_path, MCP_NPMRC.as_bytes())?;
    }
    let lock_ok = lockfile_pins_version(&dir, PACKAGE_VERSION);
    if lock_ok && resolve_package_entry(&dir).is_some() {
        return Ok(dir);
    }
    let npm = crate::agents::which("npm").ok_or_else(|| {
        tr!(
            "Brak npm w PATH. Zainstaluj Node.js z npm, aby zainstalować serwer MCP przeglądarki.",
            "npm is missing from PATH. Install Node.js with npm to install the browser MCP server."
        )
        .to_string()
    })?;
    let mut cmd = std::process::Command::new(npm);
    cmd.current_dir(&dir)
        .env_remove("INIT_CWD")
        .env_remove("NODE_PATH")
        .env_remove("npm_config_prefix")
        .env_remove("npm_config_local_prefix")
        .env("npm_config_userconfig", &npmrc_path)
        .env("npm_config_ignore_scripts", "true")
        .stdin(std::process::Stdio::null());
    if lock_ok {
        cmd.args(["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
    } else {
        cmd.args([
            "install",
            "--save-exact",
            "--package-lock",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            PACKAGE,
        ]);
    }
    let out = cmd.output().map_err(|e| {
        tr!(
            format!("Nie udało się uruchomić npm do instalacji {PACKAGE}. {e}"),
            format!("Could not run npm to install {PACKAGE}. {e}")
        )
    })?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let tail = stderr.trim().chars().take(320).collect::<String>();
        return Err(tr!(
            format!("Nie udało się zainstalować {PACKAGE} w katalogu Desk. {tail}"),
            format!("Could not install {PACKAGE} in Desk's folder. {tail}")
        ));
    }
    if !lockfile_pins_version(&dir, PACKAGE_VERSION) || resolve_package_entry(&dir).is_none() {
        return Err(tr!(
            format!("Instalacja {PACKAGE} nie utworzyła poprawnego lockfile'a lub pliku startowego."),
            format!("Installing {PACKAGE} did not produce a valid lockfile or entrypoint.")
        ));
    }
    Ok(dir)
}

fn default_spec(exe: &Path) -> McpSpec {
    McpSpec {
        name: NAME.into(),
        config: json!({
            "type": "stdio",
            "env": { "DESK_SUPPORT_DIR": "${DESK_SUPPORT_DIR}" },
            "command": exe.display().to_string(),
            "args": ["--desk-browser-mcp"],
        }),
        source: "Desk".into(),
        scope: McpScope::Global,
        project_path: None,
    }
}

fn profile_mcp_name(id: &str) -> String {
    format!("{PROFILE_PREFIX}{id}")
}

fn profile_spec(target: &ProfileMcpTarget) -> McpSpec {
    McpSpec {
        name: profile_mcp_name(&target.id),
        config: json!({
            "type": "stdio",
            "env": { "DESK_SUPPORT_DIR": "${DESK_SUPPORT_DIR}" },
            "command": target.exe.display().to_string(),
            "args": ["--desk-browser-mcp", &target.id],
        }),
        source: "Desk".into(),
        scope: McpScope::Global,
        project_path: None,
    }
}

pub(crate) fn session_specs(exe: &Path, default_available: bool, profiles: &[ProfileMcpTarget]) -> Vec<McpSpec> {
    let mut servers = Vec::with_capacity(1 + profiles.len());
    if default_available {
        servers.push(default_spec(exe));
    }
    servers.extend(profiles.iter().map(profile_spec));
    servers
}

fn uses_devtools(entry: &Value) -> bool {
    let Some(args) = entry["args"].as_array() else {
        return false;
    };
    matches!(entry["command"].as_str(), Some("npx" | "cmd"))
        && args
            .iter()
            .any(|a| a.as_str().is_some_and(|s| s.starts_with("chrome-devtools-mcp@")))
        && args.windows(2).any(|pair| {
            pair[0] == "--browserUrl"
                && pair[1].as_str().is_some_and(|s| s.starts_with("http://127.0.0.1:"))
        })
}

fn uses_desk_default_launcher(entry: &Value) -> bool {
    let Some(args) = entry["args"].as_array() else {
        return false;
    };
    args.len() == 1 && args[0].as_str() == Some("--desk-browser-mcp")
}

fn uses_desk_launcher(entry: &Value) -> bool {
    let Some(args) = entry["args"].as_array() else {
        return false;
    };
    args.len() == 2
        && args[0].as_str() == Some("--desk-browser-mcp")
        && args[1].as_str().is_some_and(|s| !s.is_empty())
}

pub(super) fn is_browser_spec(server: &McpSpec) -> bool {
    if !server.is_global() {
        return false;
    }
    if server.name == NAME
        && (uses_devtools(&server.config) || uses_desk_default_launcher(&server.config))
    {
        return true;
    }
    server.name.starts_with(PROFILE_PREFIX) && uses_desk_launcher(&server.config)
}

pub(crate) fn package_ready(support: &Path) -> bool {
    let dir = mcp_dir(support);
    lockfile_pins_version(&dir, PACKAGE_VERSION) && resolve_package_entry(&dir).is_some()
}

#[derive(Default, Debug, Serialize)]
pub(crate) struct Installed {
    pub claude: bool,
    pub codex: bool,
    pub gemini: bool,
}

/// Installation is shared by the launchers; it never depends on files in a
/// user account. Enabled/profile checks still happen per new Desk tile.
pub(crate) fn installed(support: &Path) -> Installed {
    let ready = package_ready(support);
    Installed { claude: ready, codex: ready, gemini: ready }
}

#[cfg(test)]
pub(crate) fn install_fixture(support: &Path) {
    let dir = mcp_dir(support);
    let package = dir.join("node_modules").join(PACKAGE_NAME);
    std::fs::create_dir_all(&package).unwrap();
    std::fs::write(package.join("index.js"), "// fixture only").unwrap();
    std::fs::write(package.join("package.json"), json!({ "version": PACKAGE_VERSION, "bin": "index.js" }).to_string()).unwrap();
    std::fs::write(
        dir.join("package-lock.json"),
        json!({
            "packages": { format!("node_modules/{PACKAGE_NAME}"): { "version": PACKAGE_VERSION, "integrity": "sha512-fixture" } }
        }).to_string(),
    ).unwrap();
}

fn is_legacy_global_desk_browser_entry(name: &str, cfg: &Value) -> bool {
    if name != NAME && !name.starts_with(PROFILE_PREFIX) {
        return false;
    }
    cfg.get("args")
        .and_then(Value::as_array)
        .is_some_and(|args| {
            args.iter()
                .any(|a| a.as_str() == Some("--desk-browser-mcp"))
        })
}

fn scrub_legacy_claude_json(path: &Path) -> bool {
    let Ok(bytes) = std::fs::read(path) else {
        return false;
    };
    let Ok(mut root) = serde_json::from_slice::<Value>(&bytes) else {
        return false;
    };
    let Some(servers) = root.get_mut("mcpServers").and_then(Value::as_object_mut) else {
        return false;
    };
    let stale_keys: Vec<String> = servers
        .iter()
        .filter(|(k, v)| is_legacy_global_desk_browser_entry(k, v))
        .map(|(k, _)| k.clone())
        .collect();
    if stale_keys.is_empty() {
        return false;
    }
    for k in stale_keys {
        servers.remove(&k);
    }
    if let Ok(pretty) = serde_json::to_string_pretty(&root) {
        let _ = write_atomic(path, pretty.as_bytes());
        return true;
    }
    false
}

/// Remove stale global `desk-browser` MCP entries left in `~/.claude.json` (and
/// `~/.claude-*/.claude.json`) by older Desk builds. Desk now injects browser MCP
/// only per-session via `--mcp-config`, and legacy global entries pointing at old
/// Desk binaries can suspend interactive terminal `claude` sessions with `SIGTTIN`.
pub(crate) fn cleanup_legacy_global_claude_entries(home: &Path) -> usize {
    let mut cleaned = 0usize;
    if scrub_legacy_claude_json(&home.join(".claude.json")) {
        cleaned += 1;
    }
    if let Ok(entries) = std::fs::read_dir(home) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with(".claude-"))
                && scrub_legacy_claude_json(&p.join(".claude.json"))
            {
                cleaned += 1;
            }
        }
    }
    cleaned
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn mcp_command_runs_from_desk_prefix_never_agent_cwd_with_npx_y() {
        let t = tempfile::tempdir().unwrap();
        let mcp = mcp_dir(t.path());
        fs::create_dir_all(&mcp).unwrap();
        let fake_node = t.path().join("bin").join("node");
        let fake_npx = t.path().join("bin").join("npx");

        // Without installed package, falls back to npx --prefix <mcp_dir> --no-install (never -y).
        let cmd = build_mcp_command(&mcp, 43210, |name| {
            (name == "npx").then(|| fake_npx.clone())
        })
        .unwrap();
        assert_eq!(cmd.get_program(), fake_npx.as_os_str());
        assert_eq!(cmd.get_current_dir(), Some(mcp.as_path()));
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(!args.iter().any(|a| a == "-y" || a == "--yes"));
        assert!(args.windows(2).any(|p| p[0] == "--prefix" && p[1] == mcp.display().to_string()));
        assert!(args.iter().any(|a| a == "--no-install"));
        assert!(args.iter().any(|a| a == PACKAGE));
        assert!(args.windows(2).any(|p| p == ["--browserUrl", "http://127.0.0.1:43210"]));
        assert!(args.iter().any(|a| a == "--no-usage-statistics"));
        assert!(args.iter().any(|a| a == "--redact-network-headers"));

        // Lockfile validation enforces pinned version + integrity hash.
        assert!(!lockfile_pins_version(&mcp, PACKAGE_VERSION));
        fs::write(
            mcp.join("package-lock.json"),
            serde_json::to_vec(&json!({
                "lockfileVersion": 3,
                "packages": {
                    "node_modules/chrome-devtools-mcp": {
                        "version": "1.17.0",
                        "integrity": "sha512-abc123"
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(lockfile_pins_version(&mcp, PACKAGE_VERSION));
        assert!(!lockfile_pins_version(&mcp, "1.16.0"));

        // Package with traversal bin is refused.
        let pkg_dir = mcp.join("node_modules").join(PACKAGE_NAME);
        fs::create_dir_all(pkg_dir.join("build").join("src")).unwrap();
        fs::write(
            pkg_dir.join("package.json"),
            serde_json::to_vec(&json!({"version": "1.17.0", "bin": "../../evil.js"})).unwrap(),
        )
        .unwrap();
        assert!(resolve_package_entry(&mcp).is_none());

        // Valid installed package runs directly via `node <abs entry>` with current_dir = mcp_dir.
        let entry = pkg_dir.join("build").join("src").join("index.js");
        fs::write(&entry, "// fake").unwrap();
        fs::write(
            pkg_dir.join("package.json"),
            serde_json::to_vec(&json!({
                "version": "1.17.0",
                "bin": { "chrome-devtools-mcp": "./build/src/index.js" }
            }))
            .unwrap(),
        )
        .unwrap();
        let cmd = build_mcp_command(&mcp, 43211, |name| {
            (name == "node").then(|| fake_node.clone())
        })
        .unwrap();
        assert_eq!(cmd.get_program(), fake_node.as_os_str());
        assert_eq!(cmd.get_current_dir(), Some(mcp.as_path()));
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        let expected_entry = clean_path(std::fs::canonicalize(&entry).unwrap());
        assert_eq!(args[0], expected_entry.display().to_string());
        assert!(args.windows(2).any(|p| p == ["--browserUrl", "http://127.0.0.1:43211"]));

        // Generated package.json pins exact version without ^ or ~.
        let pkg_val: Value = serde_json::from_str(&mcp_package_json()).unwrap();
        assert_eq!(pkg_val["dependencies"][PACKAGE_NAME], PACKAGE_VERSION);
    }

    #[test]
    fn browser_package_status_does_not_depend_on_any_cli_config() {
        let t = tempfile::tempdir().unwrap();
        assert!(!installed(t.path()).claude);
        install_fixture(t.path());
        let state = installed(t.path());
        assert!(state.claude && state.codex && state.gemini);
        fs::remove_file(mcp_dir(t.path()).join("node_modules").join(PACKAGE_NAME).join("index.js")).unwrap();
        let state = installed(t.path());
        assert!(!state.claude && !state.codex && !state.gemini);
    }

    #[test]
    fn browser_specs_are_rebuilt_from_available_profiles() {
        let exe = Path::new("/test/Desk 2.app/Contents/MacOS/desk");
        let p1 = ProfileMcpTarget { id: "brave-work".into(), exe: exe.into() };
        let p2 = ProfileMcpTarget { id: "chrome-personal".into(), exe: exe.into() };
        let specs = session_specs(exe, true, &[p1.clone(), p2]);
        assert_eq!(specs.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
            ["desk-browser", "desk-browser-brave-work", "desk-browser-chrome-personal"]);
        assert_eq!(specs[1].config["args"], json!(["--desk-browser-mcp", "brave-work"]));
        // Verify the same validator still excludes these names from shared
        // third-party MCP sync, including the default global legacy entry.
        assert!(specs.iter().all(is_browser_spec));
        let next = session_specs(exe, false, &[p1]);
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].name, "desk-browser-brave-work");
    }

    #[test]
    fn cleans_legacy_global_desk_browser_mcp_entries_from_claude_json() {
        let t = tempfile::tempdir().unwrap();
        let main_json = t.path().join(".claude.json");
        fs::write(
            &main_json,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "desk-browser": {
                        "type": "stdio",
                        "command": "/Applications/Desk 2.app/Contents/MacOS/desk",
                        "args": ["--desk-browser-mcp"]
                    },
                    "mm-crm": {
                        "type": "http",
                        "url": "http://127.0.0.1:9010/mcp"
                    }
                },
                "theme": "dark"
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(cleanup_legacy_global_claude_entries(t.path()), 1);
        let after: Value = serde_json::from_str(&fs::read_to_string(&main_json).unwrap()).unwrap();
        assert!(after["mcpServers"].get("desk-browser").is_none());
        assert!(after["mcpServers"].get("mm-crm").is_some());
        assert_eq!(after["theme"], "dark");
    }
}
