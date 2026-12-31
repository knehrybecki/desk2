//! Process environment for an app started from Finder: launchd gives it a
//! minimal PATH (no Homebrew, no ~/.local/bin) and often no LANG, so tmux and
//! claude would not be found or would mangle UTF-8.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{OnceLock, mpsc};
use std::time::Duration;

pub const STABLE_IDENTIFIER: &str = "local.desk2.app";
pub const DEV_IDENTIFIER: &str = "local.desk2.app.dev";
pub const STABLE_PRODUCT_NAME: &str = "Desk 2";
pub const DEV_PRODUCT_NAME: &str = "Desk Dev";
pub const STABLE_DATA_DIR_NAME: &str = "desk";
pub const DEV_DATA_DIR_NAME: &str = "desk-dev";
pub const STABLE_TMUX_SOCKET: &str = "desk";
pub const DEV_TMUX_SOCKET: &str = "desk-dev";

static DEV_MODE: OnceLock<bool> = OnceLock::new();

/// True when running a dev build (debug assertions, `DESK_DEV=1`, or a `.dev` identifier).
pub fn is_dev_build(identifier: &str, debug_assertions: bool, dev_env: bool) -> bool {
    debug_assertions || dev_env || identifier.ends_with(".dev")
}

/// Record the build identifier from Tauri config once at startup so dev builds
/// using `--config src-tauri/tauri.dev.conf.json` stay isolated even in release mode.
pub fn configure_from_identifier(identifier: &str) {
    let dev_env = std::env::var_os("DESK_DEV").is_some_and(|v| v == "1");
    let _ = DEV_MODE.set(is_dev_build(identifier, cfg!(debug_assertions), dev_env));
}

pub fn is_dev() -> bool {
    if let Some(&dev) = DEV_MODE.get() {
        return dev;
    }
    let dev_env = std::env::var_os("DESK_DEV").is_some_and(|v| v == "1");
    is_dev_build(STABLE_IDENTIFIER, cfg!(debug_assertions), dev_env)
}

/// True when the current executable is running from a macOS `.app` bundle
/// (`*.app/Contents/MacOS/*`). Unbundled `tauri dev` binaries launched under
/// `node`/`cargo` inherit the parent process's TCC identity on macOS and crash
/// with SIGABRT (`__TCC_CRASHING_DUE_TO_PRIVACY_VIOLATION__`) if they trigger
/// camera/microphone TCC prompts without the parent carrying usage keys.
#[cfg(target_os = "macos")]
pub fn running_inside_app_bundle() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.to_str().map(|s| s.contains(".app/Contents/MacOS/")))
        .unwrap_or(false)
}

pub fn data_dir_name(is_dev: bool) -> &'static str {
    if is_dev { DEV_DATA_DIR_NAME } else { STABLE_DATA_DIR_NAME }
}

pub fn tmux_socket_name(is_dev: bool) -> &'static str {
    if is_dev { DEV_TMUX_SOCKET } else { STABLE_TMUX_SOCKET }
}

pub fn tmux_socket() -> &'static str {
    tmux_socket_name(is_dev())
}

pub fn identifier_for(is_dev: bool) -> &'static str {
    if is_dev { DEV_IDENTIFIER } else { STABLE_IDENTIFIER }
}

fn default_support_dir_with(base: PathBuf, is_dev: bool) -> PathBuf {
    base.join(data_dir_name(is_dev))
}

/// Directory holding layout.json, state/, the hook script and tmux.conf.
/// Dev builds use `desk-dev` so they never touch the installed stable Desk.
pub fn support_dir() -> PathBuf {
    // A separate data folder (layout, state) for a second desk, e.g. to test.
    if let Some(dir) = std::env::var_os("DESK_SUPPORT_DIR").filter(|d| !d.is_empty()) {
        return PathBuf::from(dir);
    }
    let base = dirs::data_dir().unwrap_or_else(|| home().join("Library/Application Support"));
    default_support_dir_with(base, is_dev())
}

/// Generated Desk 2 executables/configs must not replace the ones running Desk 1 sessions use.
pub fn runtime_dir(support: &Path) -> PathBuf {
    support.join("desk2-runtime")
}

pub fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"))
}

pub fn user_shell() -> String {
    if cfg!(windows) {
        // PowerShell 7 when installed, else the one that ships with Windows.
        return crate::agents::which("pwsh")
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "powershell.exe".into());
    }
    std::env::var("SHELL")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/bin/zsh".into())
}

static CLAUDE: OnceLock<String> = OnceLock::new();

/// The `claude` the user gets in an interactive terminal (absolute path when
/// known). A login-only shell can resolve an older copy earlier in PATH, e.g.
/// Homebrew's, when ~/.local/bin is added only by ~/.zshrc.
pub fn claude_bin() -> &'static str {
    CLAUDE.get().map(String::as_str).unwrap_or("claude")
}

/// Adopt the interactive login shell's PATH and `claude`, and make sure a
/// UTF-8 locale is set.
pub fn init() {
    let inherited = inherited_session_vars(std::env::vars().map(|(k, _)| k));
    let desk_zdot = std::env::var("ZDOTDIR").ok().is_some_and(|v| v.ends_with("/queue-zdotdir"));
    let orig_zdot = std::env::var(crate::heavy::shims::ORIG_ZDOTDIR_ENV).ok().filter(|v| !v.is_empty());
    // SAFETY: called once at startup before any other thread is spawned.
    unsafe {
        for k in inherited {
            std::env::remove_var(k);
        }
        if desk_zdot {
            match orig_zdot {
                Some(orig) => std::env::set_var("ZDOTDIR", orig),
                None => std::env::remove_var("ZDOTDIR"),
            }
        }
        // Desk looks for programs of the computer in PATH and hands it on; its own window does not need it.
        if let Some(path) = crate::background::path_outside() {
            std::env::set_var("PATH", path);
        }
    }
    if cfg!(windows) {
        // Apps on Windows get the user's PATH from the environment already.
        add_install_dirs();
        if let Some(c) = crate::agents::which("claude") {
            let _ = CLAUDE.set(c.display().to_string());
        }
        return;
    }
    let fallback = {
        let h = home();
        let mut parts: Vec<String> = vec![
            h.join(".local/bin").display().to_string(),
            "/opt/homebrew/bin".into(),
            "/usr/local/bin".into(),
            h.join(".cargo/bin").display().to_string(),
        ];
        if let Ok(p) = std::env::var("PATH") {
            parts.push(p);
        }
        parts.join(":")
    };
    let probe = probe_shell();
    let path = probe.as_ref().map(|p| p.path.clone()).unwrap_or(fallback);
    if let Some(claude) = probe.and_then(|p| p.claude) {
        let _ = CLAUDE.set(claude);
    }
    // SAFETY: called once at startup before any other thread is spawned.
    unsafe {
        std::env::set_var("PATH", path);
        if std::env::var("LANG").map(|v| v.is_empty()).unwrap_or(true) {
            std::env::set_var("LANG", "en_US.UTF-8");
        }
    }
    add_install_dirs();
}

/// Lightweight environment init for headless CLI helper modes (`--desk-browser-mcp`,
/// `--desk-browser-start`): NEVER spawns an interactive `zsh -ilc` shell so a parent
/// terminal/Claude session can never receive `SIGTTIN` (`zsh: suspended (tty input)`).
pub fn init_cli() {
    let inherited = inherited_session_vars(std::env::vars().map(|(k, _)| k));
    let desk_zdot = std::env::var("ZDOTDIR").ok().is_some_and(|v| v.ends_with("/queue-zdotdir"));
    let orig_zdot = std::env::var(crate::heavy::shims::ORIG_ZDOTDIR_ENV).ok().filter(|v| !v.is_empty());
    // SAFETY: called once at startup before any other thread is spawned.
    unsafe {
        for k in inherited {
            std::env::remove_var(k);
        }
        if desk_zdot {
            match orig_zdot {
                Some(orig) => std::env::set_var("ZDOTDIR", orig),
                None => std::env::remove_var("ZDOTDIR"),
            }
        }
        if let Some(path) = crate::background::path_outside() {
            std::env::set_var("PATH", path);
        }
    }
    let h = home();
    let mut paths: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    for dir in [
        h.join(".local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        h.join(".cargo/bin"),
        h.join(".opencode/bin"),
    ] {
        if !paths.contains(&dir) {
            paths.push(dir);
        }
    }
    if let Ok(path) = std::env::join_paths(paths) {
        // SAFETY: called once at startup before any other thread is spawned.
        unsafe {
            std::env::set_var("PATH", path);
            if std::env::var("LANG").map(|v| v.is_empty()).unwrap_or(true) {
                std::env::set_var("LANG", "en_US.UTF-8");
            }
        }
    }
}

/// The folders agent installers use (see `agents::installer`), at the end of
/// PATH: an agent desk installed is found even when the shell profile does
/// not add its folder.
fn add_install_dirs() {
    let h = home();
    let mut paths: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    let mut extras = vec![h.join(".local").join("bin"), h.join(".opencode").join("bin")];
    #[cfg(not(windows))]
    {
        extras.push(PathBuf::from("/opt/homebrew/bin"));
        extras.push(PathBuf::from("/usr/local/bin"));
    }
    for dir in extras {
        if !paths.contains(&dir) {
            paths.push(dir);
        }
    }
    if let Ok(path) = std::env::join_paths(paths) {
        // SAFETY: called once at startup before any other thread is spawned.
        unsafe { std::env::set_var("PATH", path) };
    }
}

/// Variables desk inherits from whatever started it, which must not reach
/// the sessions (your shell profile sets your own again):
/// - from inside a Claude Code session (a terminal in the Claude app): every
///   agent would be that session's child, with no transcript saved, the host
///   app's API endpoint and tokens;
/// - from a package script (`pnpm tauri dev`): `COREPACK_ROOT` makes pnpm in
///   every session think corepack runs it and refuse the project's version,
///   and `npm_*` / `NODE_PATH` point at desk's own scripts.
pub fn inherited_session_vars(names: impl Iterator<Item = String>) -> Vec<String> {
    let names: Vec<String> = names.collect();
    let claude = names
        .iter()
        .any(|k| k == "CLAUDECODE" || k == "CLAUDE_CODE_CHILD_SESSION");
    let script = names
        .iter()
        .any(|k| k == "npm_lifecycle_event" || k == "npm_command" || k == "PNPM_SCRIPT_SRC_DIR");
    names
        .into_iter()
        .filter(|k| {
            let from_claude = (k.starts_with("CLAUDE") && k != "CLAUDE_CONFIG_DIR")
                || k.starts_with("ANTHROPIC_")
                || k.starts_with("MCP_")
                || k == "AI_AGENT";
            let from_script = k.starts_with("npm_")
                || matches!(k.as_str(), "PNPM_SCRIPT_SRC_DIR" | "NODE_PATH" | "INIT_CWD");
            let from_queue = matches!(
                k.as_str(),
                "DESK_QUEUE_BIN" | "DESK_QUEUE_ZDOTDIR" | "DESK_ORIG_ZDOTDIR" | "DESK_QUEUE_IN" | "DESK_BOT_OWNER"
            );
            (claude && from_claude) || (script && from_script) || k == "COREPACK_ROOT" || from_queue
        })
        .collect()
}

#[derive(Debug, PartialEq, Eq)]
struct Probe {
    path: String,
    claude: Option<String>,
}

/// Ask an interactive login shell for PATH and `command -v claude`, with a
/// 3 s timeout so a slow shell profile cannot block startup.
///
/// Detaches into its own session (`setsid`) on Unix so an interactive probe
/// shell (`zsh -ilc`) never inherits the caller's controlling terminal (`/dev/tty`):
/// without `setsid`, running `desk --desk-browser-mcp` as an MCP child of
/// Claude Code causes `zsh -i` to grab `/dev/tty` and suspend `claude` with
/// `SIGTTIN` (`zsh: suspended (tty input) claude`).
fn probe_shell() -> Option<Probe> {
    let (tx, rx) = mpsc::channel();
    let shell = user_shell();
    std::thread::spawn(move || {
        let mut cmd = crate::background::command(shell);
        cmd.args([
            "-ilc",
            "printf '__DESK_PATH__%s__DESK_CLAUDE__%s__DESK_END__' \"$PATH\" \"$(command -v claude)\"",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // SAFETY: setsid() is async-signal-safe and detaches the child from
            // any controlling terminal before exec so interactive zsh cannot
            // touch the parent process group's tty.
            unsafe {
                cmd.pre_exec(|| {
                    libc::setsid();
                    Ok(())
                });
            }
        }
        let out = cmd.output();
        let _ = tx.send(out);
    });
    let out = rx.recv_timeout(Duration::from_secs(3)).ok()?.ok()?;
    parse_probe(&String::from_utf8_lossy(&out.stdout))
}

fn parse_probe(stdout: &str) -> Option<Probe> {
    let rest = stdout.rsplit_once("__DESK_PATH__")?.1;
    let (path, rest) = rest.split_once("__DESK_CLAUDE__")?;
    let claude = rest.split_once("__DESK_END__")?.0.trim();
    let path = path.trim();
    (!path.is_empty()).then(|| Probe {
        path: path.to_string(),
        // Only an absolute path: an alias or function name is not runnable from tmux.
        claude: claude.starts_with('/').then(|| claude.to_string()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_a_parent_claude_sessions_variables() {
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let inside = names(&[
            "PATH",
            "CLAUDECODE",
            "CLAUDE_CODE_CHILD_SESSION",
            "CLAUDE_CODE_SESSION_ID",
            "CLAUDE_CONFIG_DIR",
            "ANTHROPIC_BASE_URL",
            "MCP_CONNECTION_NONBLOCKING",
            "AI_AGENT",
            "HOME",
        ]);
        assert_eq!(
            inherited_session_vars(inside.into_iter()),
            names(&[
                "CLAUDECODE",
                "CLAUDE_CODE_CHILD_SESSION",
                "CLAUDE_CODE_SESSION_ID",
                "ANTHROPIC_BASE_URL",
                "MCP_CONNECTION_NONBLOCKING",
                "AI_AGENT",
            ])
        );
        // Started normally: your own ANTHROPIC_* settings stay.
        let outside = names(&[
            "PATH",
            "ANTHROPIC_API_KEY",
            "CLAUDE_CONFIG_DIR",
            "NODE_PATH",
        ]);
        assert!(inherited_session_vars(outside.into_iter()).is_empty());
        // Started by `pnpm tauri dev`: the script's variables go, yours stay.
        let script = names(&[
            "PATH",
            "PNPM_HOME",
            "npm_lifecycle_event",
            "npm_config_globalconfig",
            "PNPM_SCRIPT_SRC_DIR",
            "COREPACK_ROOT",
            "NODE_PATH",
        ]);
        assert_eq!(
            inherited_session_vars(script.into_iter()),
            names(&[
                "npm_lifecycle_event",
                "npm_config_globalconfig",
                "PNPM_SCRIPT_SRC_DIR",
                "COREPACK_ROOT",
                "NODE_PATH",
            ])
        );
    }

    #[test]
    fn probe_ignores_profile_noise() {
        let out =
            "zoxide: warning\n__DESK_PATH__/a/bin:/usr/bin__DESK_CLAUDE__/a/bin/claude__DESK_END__";
        assert_eq!(
            parse_probe(out),
            Some(Probe {
                path: "/a/bin:/usr/bin".into(),
                claude: Some("/a/bin/claude".into())
            })
        );
    }

    #[test]
    fn dev_and_stable_use_distinct_identifiers_dirs_sockets_and_locks() {
        assert!(!is_dev_build("local.desk2.app", false, false));
        assert!(is_dev_build("local.desk2.app.dev", false, false));
        assert!(is_dev_build("local.desk2.app", true, false));
        assert!(is_dev_build("local.desk2.app", false, true));

        assert_ne!(identifier_for(true), identifier_for(false));
        assert!(identifier_for(true).ends_with(".dev"));
        assert_ne!(data_dir_name(true), data_dir_name(false));
        assert_ne!(tmux_socket_name(true), tmux_socket_name(false));

        let base = PathBuf::from("/tmp/data-base");
        assert_eq!(default_support_dir_with(base.clone(), false), base.join("desk"));
        assert_eq!(default_support_dir_with(base.clone(), true), base.join("desk-dev"));

        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let stable_raw = std::fs::read_to_string(manifest_dir.join("tauri.conf.json")).unwrap();
        let dev_raw = std::fs::read_to_string(manifest_dir.join("tauri.dev.conf.json")).unwrap();
        let stable: serde_json::Value = serde_json::from_str(&stable_raw).unwrap();
        let dev: serde_json::Value = serde_json::from_str(&dev_raw).unwrap();
        let stable_id = stable["identifier"].as_str().unwrap();
        let dev_id = dev["identifier"].as_str().unwrap();
        assert_eq!(stable_id, STABLE_IDENTIFIER);
        assert_eq!(dev_id, DEV_IDENTIFIER);
        assert_ne!(dev_id, stable_id);
        assert!(dev_id.ends_with(".dev"));
        assert_eq!(dev["productName"].as_str(), Some(DEV_PRODUCT_NAME));
    }

    #[test]
    fn probe_without_claude_or_path() {
        let out = "__DESK_PATH__/usr/bin__DESK_CLAUDE__claude: aliased to x__DESK_END__";
        assert_eq!(parse_probe(out).unwrap().claude, None);
        assert_eq!(
            parse_probe("__DESK_PATH____DESK_CLAUDE____DESK_END__"),
            None
        );
        assert_eq!(parse_probe("no marker"), None);
    }
}
