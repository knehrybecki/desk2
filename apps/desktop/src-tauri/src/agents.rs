//! Coding agents a tile can run: Claude Code (with desk's state hooks), other
//! CLIs such as Codex or opencode, a plain shell, or a command added by hand.

use crate::agent_catalog::{self as catalog, Permission};
use crate::tmux::shell_quote;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub(crate) mod missing;
pub(crate) use missing::Absent;
use missing::Step;

/// The plain shell tile: no command, the pane is just a login shell.
const SHELL: &str = "shell";

/// Target shell syntax for login and install-then-login terminal commands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LoginShell {
    Posix,
    PowerShell,
    Cmd,
}

pub(crate) fn current_shell() -> LoginShell {
    if !cfg!(windows) {
        return LoginShell::Posix;
    }
    let sh = crate::env::user_shell().to_ascii_lowercase();
    if sh.ends_with("cmd.exe") || sh.ends_with("\\cmd") || sh == "cmd" {
        LoginShell::Cmd
    } else {
        LoginShell::PowerShell
    }
}

/// Official install commands of a catalog agent, (POSIX sh, PowerShell).
/// A tile that the person opens for an agent which is not installed runs it first, in view.
/// None when this platform has no command (the UI shows where to read how).
fn installer(id: &str) -> Option<(&'static str, &'static str)> {
    let id = if id == "agy" { "antigravity" } else { id };
    let entry = catalog::get(id)?;
    entry.installer(cfg!(windows))?;
    Some((entry.install_sh, entry.install_ps))
}

/// How PowerShell calls `program` that an installer has just put in PATH. For a package of npm its plain name would be
/// a `.ps1`, which Windows refuses to run by default (W-20).
pub(crate) fn fresh_in_powershell(program: &str) -> String {
    let of_npm = catalog::get(program).is_some_and(|e| e.cmd == program && e.install_ps.starts_with("npm.cmd "));
    if of_npm { format!("{program}.cmd") } else { program.to_string() }
}

/// Where the installers above put programs that may not be in PATH yet
/// (desk adds them to its own PATH too, see env.rs).
const INSTALL_DIRS: &str = "$HOME/.local/bin:$HOME/.opencode/bin:/opt/homebrew/bin:/usr/local/bin";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomAgent {
    pub id: String,
    pub command: String,
    /// The command speaks ACP over stdio when given `--acp`-style arguments
    /// itself, so its chat can open in desk (see `AgentInfo::acp`).
    #[serde(default)]
    pub acp: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub id: String,
    /// Name to show; the id for a custom agent.
    pub name: String,
    pub command: String,
    pub installed: bool,
    /// Not installed, but desk installs it when a tile opens it.
    pub installable: bool,
    pub builtin: bool,
    /// Speaks ACP: its chat can open in desk instead of the terminal.
    pub acp: bool,
    /// Its ACP chat has all the permission modes, so it is a choice in the model picker.
    pub acp_modes: bool,
    /// Where the safety brake looks at its steps: in its chats, or `everywhere`, so in terminals, bots and workflows too.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brake: Option<&'static str>,
    /// How to install a missing agent: the command, or the page to read.
    pub install_hint: String,
}

/// Catalog agents in order, with the plain shell after the six long-standing ones.
fn catalog_ids() -> impl Iterator<Item = &'static str> {
    let (head, tail) = catalog::CATALOG.split_at(6);
    head.iter().map(|e| e.id).chain([SHELL]).chain(tail.iter().map(|e| e.id))
}

/// Built-ins first, then custom ones (a custom id never shadows a built-in).
pub fn list(custom: &[CustomAgent]) -> Vec<AgentInfo> {
    let builtin = catalog_ids().map(|id| {
        let entry = catalog::get(id);
        let command = command_for(id, &[]).unwrap_or_default();
        let installed = is_installed(id, &command);
        AgentInfo {
            id: id.to_string(),
            name: entry.map_or(id, |e| e.name).to_string(),
            installable: !installed && installer(id).is_some(),
            install_hint: if installed { String::new() } else { install_hint(entry) },
            acp: entry.is_some_and(|e| e.acp.is_some()),
            acp_modes: catalog::acp_modes(id).is_some(),
            brake: brake(id),
            command,
            installed,
            builtin: true,
        }
    });
    let custom = custom
        .iter()
        .filter(|c| id_is_free(&c.id))
        .map(|c| AgentInfo {
            id: c.id.clone(),
            name: c.id.clone(),
            command: c.command.clone(),
            installed: is_installed(&c.id, &c.command),
            installable: false,
            builtin: false,
            acp: c.acp,
            acp_modes: false,
            brake: None,
            install_hint: String::new(),
        });
    builtin.chain(custom).collect()
}

/// Automatically discovered available (installed) agents only.
/// Scans PATH and standard CLI install locations on every call so newly
/// installed agents appear automatically without manual adding or restart.
pub fn list_available(custom: &[CustomAgent]) -> Vec<AgentInfo> {
    list(custom)
        .into_iter()
        .filter(|a| a.installed)
        .map(|mut a| {
            a.installable = false;
            a.install_hint.clear();
            a
        })
        .collect()
}

/// Whether `id` is an agent outside the four chat backends whose chat runs over
/// ACP: a catalog agent that speaks it, or a custom agent marked ACP.
pub fn speaks_acp(id: &str) -> bool {
    if ["claude", "codex", "gemini", "opencode"].contains(&id) {
        return false;
    }
    match catalog::get(id) {
        Some(entry) => entry.acp.is_some(),
        None => {
            let layout = crate::layout::desk2_path(&crate::env::support_dir());
            crate::layout::load(&layout).agents.iter().any(|c| c.id == id && c.acp)
        }
    }
}

/// A custom agent may not take the id of a catalog agent or the shell.
fn id_is_free(id: &str) -> bool {
    id != SHELL && catalog::get(id).is_none()
}

fn install_hint(entry: Option<&catalog::Entry>) -> String {
    let Some(entry) = entry else { return String::new() };
    entry
        .installer(cfg!(windows))
        .map_or_else(|| format!("https://{}", entry.home), str::to_string)
}

/// Resume only a known conversation by its exact id: Claude by `--resume`,
/// Codex by `resume <thread>`. Otherwise use the ordinary agent command.
pub fn restore_command(agent: &str, resume: Option<&str>) -> Result<Option<String>, String> {
    if let Some(id) = resume {
        if !crate::conversations::is_session_id(id) {
            return Err(format!("cannot resume {agent} {id}"));
        }
        return match agent {
            "claude" => Ok(Some(format!("claude --resume {id}"))),
            "codex" => Ok(Some(format!("codex resume {id}"))),
            _ => Err(format!("cannot resume {agent} {id}")),
        };
    }
    Ok(None)
}

/// Command line for an agent id, from the catalog or the custom list.
pub fn command_for(id: &str, custom: &[CustomAgent]) -> Option<String> {
    if id == SHELL {
        return Some(String::new());
    }
    if let Some(entry) = catalog::get(id) {
        return Some(catalog_command(entry));
    }
    custom.iter().find(|c| c.id == id).map(|c| c.command.clone())
}

/// What a terminal runs for a catalog agent: Gemini prefers Antigravity when it
/// is installed, and an agent installed only under an alias runs that alias.
fn catalog_command(entry: &catalog::Entry) -> String {
    catalog_command_with(entry, which)
}

fn catalog_command_with(entry: &catalog::Entry, which: impl Fn(&str) -> Option<PathBuf>) -> String {
    if entry.id == "gemini" {
        return crate::chat::pick_program(crate::chat::Agent::Gemini, which("agy").is_some()).to_string();
    }
    let launch = entry.launch_command();
    if which(entry.cmd).is_none()
        && let Some(alias) = entry.aliases.iter().find(|a| which(a).is_some())
    {
        return launch.replacen(entry.cmd, alias, 1);
    }
    launch.to_string()
}

/// How Claude starts with full permissions. A company policy may forbid that
/// mode, and Claude then quietly asks about everything; `auto` is the freest
/// mode such a policy leaves.
pub fn claude_full() -> &'static str {
    claude_full_under(claude_policies())
}

/// Claude has the brake as a hook, the others ask Desk before each step of a chat (chat/policy.rs).
fn brake(id: &str) -> Option<&'static str> {
    match id {
        "claude" => brake_under(claude_policies()),
        "codex" | "opencode" | "mistral-vibe" => Some("chat"),
        _ => None,
    }
}

/// A company policy may close all hooks but its own.
fn brake_under(policies: &Path) -> Option<&'static str> {
    (!policy(policies, |v| v["disableAllHooks"] == true || v["allowManagedHooksOnly"] == true)).then_some("everywhere")
}

fn claude_policies() -> &'static Path {
    Path::new(if cfg!(test) {
        "/nonexistent"
    } else if cfg!(target_os = "macos") {
        "/Library/Application Support/ClaudeCode"
    } else if cfg!(windows) {
        "C:\\Program Files\\ClaudeCode"
    } else {
        "/etc/claude-code"
    })
}

/// Whether any of the policies in this folder says it.
fn policy(policies: &Path, says: impl Fn(&serde_json::Value) -> bool) -> bool {
    let parts = std::fs::read_dir(policies.join("managed-settings.d")).into_iter().flatten().flatten().map(|e| e.path());
    std::iter::once(policies.join("managed-settings.json"))
        .chain(parts)
        .filter_map(|file| serde_json::from_slice(&std::fs::read(file).ok()?).ok())
        .any(|v| says(&v))
}

fn claude_full_under(policies: &Path) -> &'static str {
    let forbidden = policy(policies, |v| v["permissions"]["disableBypassPermissionsMode"] == "disable");
    if forbidden { "--permission-mode auto" } else { "--dangerously-skip-permissions" }
}

/// Add Desk's permission setting (`ask`, `edits`, `auto`, `yolo`; anything else
/// adds nothing) to an agent's command. Returns the command and the environment
/// to start it with. Agents outside the catalog, and a command that already
/// sets the flag itself, are left alone.
pub fn with_permission(id: &str, command: &str, setting: &str) -> (String, Vec<(String, String)>) {
    // Gemini runs as Antigravity when that is what is installed: its flags apply.
    let id = if id == "gemini" && first_word(command) == Some("agy") { "antigravity" } else { id };
    let Some(entry) = catalog::get(id) else { return (command.to_string(), vec![]) };
    let (flags, env) = entry.permission(Permission::parse(setting));
    let flags = if id == "claude" && setting == "yolo" { claude_full() } else { flags };
    // A permission flag the owner already wrote (also `--flag=value` or quoted) wins over Desk's setting.
    let names = |flag: &str| command.split_whitespace().any(|tok| tok.trim_matches(['\'', '"']).split('=').next() == Some(flag));
    let own = flags.split_whitespace().next().is_some_and(names)
        || [
            "--permission-mode", "--dangerously-skip-permissions", "--ask-for-approval", "--full-auto",
            "--dangerously-bypass-approvals-and-sandbox", "--approval-mode", "--yolo", "--sandbox", "-a", "-s", "-y",
        ]
        .into_iter()
        .any(names);
    let command = if flags.is_empty() || own { command.to_string() } else { format!("{command} {flags}") };
    (command, env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
}

/// The command with more arguments, each quoted for the shell of the terminal.
pub(crate) fn with_arguments(mut command: String, extra: &[String]) -> String {
    for arg in extra {
        command.push(' ');
        command.push_str(&if cfg!(windows) { ps_quote(arg) } else { crate::tmux::shell_quote(arg) });
    }
    command
}

fn is_installed(id: &str, command: &str) -> bool {
    if id == "claude" {
        return resolve_claude(crate::env::claude_bin(), which).is_some();
    }
    first_word(command).is_none_or(|program| which(program).is_some())
}

/// The app's PATH includes the shell probe/fallback; an already-running
/// tmux's login shell can have a different PATH. Pin the actual executable.
fn resolve_claude(preferred: &str, which: impl Fn(&str) -> Option<PathBuf>) -> Option<PathBuf> {
    which(preferred)
        .or_else(|| if preferred == "claude" { None } else { which("claude") })
        .and_then(|path| std::path::absolute(path).ok())
}

fn claude_program(absent: bool) -> String {
    // When it is missing now, the shell of the terminal looks for it, after the installer
    // has put it on PATH, not Desk from an obsolete absolute path.
    if absent {
        return "claude".into();
    }
    resolve_claude(crate::env::claude_bin(), which)
        .map_or_else(|| "claude".into(), |path| path.display().to_string())
}

/// Whether a built-in agent has no program here. A command added by hand may be an alias or a function,
/// which only the person's own shell knows.
fn is_missing(id: &str, command: &str) -> bool {
    (id == "agy" || catalog::get(id).is_some()) && !is_installed(id, command)
}

/// Why no session of this agent can open, when it is not installed and no terminal is to say so.
pub(crate) fn refuse_missing(id: &str, command: &str, folder: &Path, absent: Absent) -> Result<(), String> {
    if absent == Absent::Refuse && is_missing(id, command) { Err(missing::text(id, id, folder)) } else { Ok(()) }
}

/// What the script does before a built-in that is not installed.
fn before(id: &str, command: &str, folder: &Path, absent: Absent) -> Option<Step> {
    is_missing(id, command).then(|| missing::step(id, folder, absent))
}

/// Shell script run in the tmux pane. After the agent exits the pane falls
/// back to a login shell so the tile stays usable.
pub fn launch_script(id: &str, command: &str, hooks_settings: &Path) -> String {
    launch_script_with_mcp(id, command, hooks_settings, None, Path::new(""), Absent::Say)
}

/// Like [`launch_script`], also passing Claude's per-session `--mcp-config`.
/// `folder` and `absent`: where the agent works, and what happens when it is not installed.
pub(crate) fn launch_script_with_mcp(
    id: &str,
    command: &str,
    hooks_settings: &Path,
    mcp_config: Option<&Path>,
    folder: &Path,
    absent: Absent,
) -> String {
    script(
        id,
        command,
        hooks_settings,
        mcp_config,
        before(id, command, folder, absent),
    )
}

/// API accounts run an already-installed CLI without inheriting the key into
/// the fallback shell or an installer. The caller sets env on this child only.
pub fn launch_api_script(id: &str, command: &str, hooks_settings: &Path, mcp_config: Option<&Path>) -> String {
    let script = script(id, command, hooks_settings, mcp_config, None);
    let suffix = format!("; exec {} -l", shell_quote(&crate::env::user_shell()));
    script.strip_suffix(&suffix).unwrap_or(&script).to_owned()
}

/// The script of a terminal without an agent.
fn plain_shell() -> String {
    format!("exec {} -li", shell_quote(&crate::env::user_shell()))
}

/// Whether this launch script does nothing but start the person's shell.
pub(crate) fn is_plain_shell(script: &str) -> bool {
    script == plain_shell()
}

/// `launch_script`, with the step before the agent given: tests do not depend on
/// which agents the machine has.
fn script(
    id: &str,
    command: &str,
    hooks_settings: &Path,
    mcp_config: Option<&Path>,
    step: Option<Step>,
) -> String {
    let shell = shell_quote(&crate::env::user_shell());
    let run = if id == "claude" {
        let mcp_flag = mcp_config
            .map(|p| format!(" --mcp-config {}", shell_quote(&p.display().to_string())))
            .unwrap_or_default();
        // Ctrl+G: desk's prompt rewriter when desk set DESK_PROMPT_EDITOR
        // (prompt_ai.rs); keep the user's editor for other files. The explicit
        // env command also works after the installer's `exec`; shell assignments
        // after `exec` would be parsed as the name of the program to run.
        // `--mcp-config` takes every word up to the next option: it stands before `--settings`,
        // so that a first message in `command` is not read as one more file.
        format!(
            "env DESK_ORIG_VISUAL=\"${{VISUAL:-$EDITOR}}\" VISUAL=\"${{DESK_PROMPT_EDITOR:-$VISUAL}}\" {}{} --settings {}{}",
            shell_quote(&claude_program(step.is_some())),
            mcp_flag,
            shell_quote(&hooks_settings.display().to_string()),
            claude_args(command)
        )
    } else if command.trim().is_empty() {
        return plain_shell();
    } else {
        resolve_command(command, which)
    };
    let run = match step {
        Some(Step::Install(sh, _)) => install_then_run(id, first_word(command).unwrap_or(id), sh, &run),
        Some(Step::Say(text)) => missing::run_or_say(first_word(command).unwrap_or(id), &run, &text),
        None => run,
    };
    format!("{run}; exec {shell} -l")
}

/// `/bin/sh` script: install the agent with its official installer, then run
/// it. A missing curl or npm, or a failed install, leaves the login shell.
///
/// tmux starts the same script again when a lost disk is back: an agent that is there by then only runs.
fn install_then_run(id: &str, program: &str, install: &str, run: &str) -> String {
    let mut lines = vec![format!("command -v {} >/dev/null 2>&1 && exec {run}", shell_quote(program))];
    lines.extend(missing::install_lines(id, install));
    lines.push(format!("exec {run}"));
    format!("/bin/sh -c {}", shell_quote(&lines.join("\n")))
}

/// Program and arguments for a native (Windows) session: the agent runs in
/// PowerShell, which stays open after the agent exits, like the tmux pane.
/// Elsewhere (native sessions for testing) it is the login shell script.
pub fn launch_argv(id: &str, command: &str, hooks_settings: &Path) -> Vec<String> {
    launch_argv_with_mcp(id, command, hooks_settings, None, Path::new(""), Absent::Say)
}

/// Like [`launch_argv`], also passing what [`launch_script_with_mcp`] takes.
pub(crate) fn launch_argv_with_mcp(
    id: &str,
    command: &str,
    hooks_settings: &Path,
    mcp_config: Option<&Path>,
    folder: &Path,
    absent: Absent,
) -> Vec<String> {
    argv(
        id,
        command,
        hooks_settings,
        mcp_config,
        before(id, command, folder, absent),
    )
}

fn argv(
    id: &str,
    command: &str,
    hooks_settings: &Path,
    mcp_config: Option<&Path>,
    step: Option<Step>,
) -> Vec<String> {
    let shell = crate::env::user_shell();
    if !cfg!(windows) {
        return vec![
            shell,
            "-lc".into(),
            script(id, command, hooks_settings, mcp_config, step),
        ];
    }
    let run = if id == "claude" {
        let mcp_flag = mcp_config
            .map(|p| format!(" --mcp-config {}", ps_quote(&p.display().to_string())))
            .unwrap_or_default();
        format!(
            "& {}{} --settings {}{}",
            ps_quote(&claude_program(step.is_some())),
            mcp_flag,
            ps_quote(&hooks_settings.display().to_string()),
            claude_args(command)
        )
    } else if command.trim().is_empty() {
        return vec![shell, "-NoLogo".into()];
    } else {
        let trimmed = command.trim();
        let first = first_word(trimmed).unwrap_or(trimmed);
        let program = which(first).map_or_else(|| fresh_in_powershell(first), |p| p.display().to_string());
        format!("& {}{}", ps_quote(&program), &trimmed[first.len()..])
    };
    let run = match step {
        // Installers add their folder to the user's PATH in the registry.
        Some(Step::Install(_, ps)) => format!(
            "{}; if ($mine) {{ $env:Path = [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine') + \";$HOME\\.local\\bin;$env:APPDATA\\npm\"; {run} }}",
            missing::install_in_powershell(id, ps)
        ),
        Some(Step::Say(text)) => missing::run_or_say_in_powershell(first_word(command).unwrap_or(id), &run, &text),
        None => run,
    };
    vec![
        shell,
        "-NoLogo".into(),
        "-NoExit".into(),
        "-Command".into(),
        run,
    ]
}

/// What follows `claude` in its command: `--resume <id>` for a conversation
/// picked up with ⌘S (open_session checks the id), else nothing.
fn claude_args(command: &str) -> &str {
    command.trim().strip_prefix("claude").filter(|a| a.starts_with(' ')).unwrap_or("")
}

/// PowerShell single-quoted string literal.
pub fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Replace the program name with its absolute path when found, so the same
/// binary runs as in the user's interactive shell (the pane's login shell may
/// order PATH differently). Arguments are kept as written.
pub fn resolve_command(command: &str, which: impl Fn(&str) -> Option<PathBuf>) -> String {
    let trimmed = command.trim();
    let Some(first) = first_word(trimmed) else {
        return trimmed.to_string();
    };
    match which(first) {
        Some(path) => format!(
            "{}{}",
            shell_quote(&path.display().to_string()),
            &trimmed[first.len()..]
        ),
        None => trimmed.to_string(),
    }
}

fn first_word(command: &str) -> Option<&str> {
    command.split_whitespace().next()
}

/// Look a program up in PATH (the interactive shell's PATH, set at startup).
/// On Windows also tries the PATHEXT extensions (`claude` -> `claude.exe`,
/// `pnpm` -> `pnpm.cmd`).
pub fn which(program: &str) -> Option<PathBuf> {
    let exts: Vec<String> = if cfg!(windows) && Path::new(program).extension().is_none() {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
            .split(';')
            .filter(|e| !e.is_empty())
            .map(|e| e.to_ascii_lowercase())
            .collect()
    } else {
        vec![String::new()]
    };
    let candidates = |dir: &Path| -> Vec<PathBuf> {
        exts.iter()
            .map(|e| dir.join(format!("{program}{e}")))
            .collect()
    };
    if program.contains('/') || (cfg!(windows) && program.contains('\\')) {
        return candidates(Path::new(""))
            .into_iter()
            .find(|p| is_executable(p));
    }
    let from_path = std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .flat_map(|dir| candidates(&dir))
            .find(|p| is_executable(p))
    });
    if from_path.is_some() {
        return from_path;
    }
    // Also probe standard CLI install directories so agents installed after
    // Desk launched are picked up automatically without restarting.
    extra_search_dirs()
        .into_iter()
        .flat_map(|dir| candidates(&dir))
        .find(|p| is_executable(p))
}

fn extra_search_dirs() -> Vec<PathBuf> {
    let h = crate::env::home();
    let mut dirs = vec![
        h.join(".local").join("bin"),
        h.join(".opencode").join("bin"),
        h.join(".cargo").join("bin"),
        h.join(".bun").join("bin"),
        h.join(".volta").join("bin"),
        h.join(".npm-global").join("bin"),
    ];
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(appdata).join("npm"));
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(local).join("Antigravity").join("bin"));
        }
    }
    #[cfg(not(windows))]
    {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
    }
    dirs
}

#[cfg(unix)]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(p: &Path) -> bool {
    p.is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switching_accounts_resumes_only_the_exact_conversation() {
        let id = "11111111-2222-4333-8444-555555555555";
        assert_eq!(restore_command("claude", Some(id)).unwrap(), Some(format!("claude --resume {id}")));
        assert_eq!(restore_command("claude", None).unwrap().or_else(|| command_for("claude", &[])).as_deref(), Some("claude"));
        assert_eq!(restore_command("codex", None).unwrap().or_else(|| command_for("codex", &[])), command_for("codex", &[]));
        assert_eq!(restore_command("claude", None).unwrap(), None);
        assert!(restore_command("claude", Some("not-an-id")).is_err());
        assert_eq!(restore_command("codex", Some(id)).unwrap(), Some(format!("codex resume {id}")));
        assert!(restore_command("codex", Some("--last")).is_err());
        assert!(restore_command("gemini", Some(id)).is_err());
    }

    #[test]
    fn resolves_program_and_keeps_arguments() {
        let which = |w: &str| (w == "codex").then(|| PathBuf::from("/opt/bin/codex"));
        assert_eq!(
            resolve_command("codex --full-auto", which),
            "'/opt/bin/codex' --full-auto"
        );
        assert_eq!(resolve_command("  codex  ", which), "'/opt/bin/codex'");
        assert_eq!(resolve_command("unknown -x", which), "unknown -x");
        assert_eq!(resolve_command("", which), "");
    }

    #[test]
    fn uses_the_app_path_when_claude_probe_is_missing_or_stale() {
        let path = std::path::absolute("tools-with-spaces/Claude Code").unwrap();
        let lookup = |name: &str| (name == "claude").then(|| path.clone());
        assert_eq!(resolve_claude("claude", lookup), Some(path.clone()));
        assert_eq!(resolve_claude("old-claude", lookup), Some(path.clone()));
        assert_eq!(resolve_claude("claude", |_| None), None);
    }

    #[test]
    fn launch_scripts() {
        let hooks = Path::new("/s/claude-hooks.json");
        let claude = script("claude", "claude", hooks, None, None);
        assert!(
            claude.contains("--settings '/s/claude-hooks.json'"),
            "{claude}"
        );
        assert!(claude.ends_with(" -l"));
        assert!(
            claude.starts_with("env DESK_ORIG_VISUAL=\"${VISUAL:-$EDITOR}\" VISUAL=\"${DESK_PROMPT_EDITOR:-$VISUAL}\" "),
            "{claude}"
        );
        let with_mcp = script("claude", "claude 'say hello'", hooks, Some(Path::new("/s/mcp.json")), None);
        assert!(
            with_mcp.contains("--mcp-config '/s/mcp.json' --settings '/s/claude-hooks.json' 'say hello';"),
            "{with_mcp}"
        );
        let resumed = script("claude", "claude --resume 0f096eef-0a11-4750-93d4-7f09562dc824", hooks, None, None);
        assert!(
            resumed.contains("--settings '/s/claude-hooks.json' --resume 0f096eef-0a11-4750-93d4-7f09562dc824;"),
            "{resumed}"
        );
        assert!(script("shell", "", hooks, None, None).starts_with("exec "));
        let custom = script("mine", "definitely-not-installed-xyz --flag", hooks, None, None);
        assert!(
            custom.starts_with("definitely-not-installed-xyz --flag; exec "),
            "{custom}"
        );
        // Not installed: the installer runs first, then the same claude line.
        let install = script("claude", "claude", hooks, None, Some(missing::step("claude", hooks, Absent::Install)));
        assert!(install.starts_with("/bin/sh -c '"), "{install}");
        assert!(install.contains("https://claude.ai/install.sh"), "{install}");
        assert!(install.ends_with(" -l"), "{install}");
        // A session that comes back only says it: the command to install stands in the text and is not run.
        let absent = script("claude", "claude", hooks, None, Some(missing::step("claude", hooks, Absent::Say)));
        assert!(absent.starts_with("/bin/sh -c 'command -v ") && absent.contains("printf") && !absent.contains("desk-install"), "{absent}");
        assert!(absent.ends_with(" -l"), "{absent}");
    }

    #[test]
    #[cfg(unix)]
    fn a_missing_agent_is_installed_in_view_then_run() {
        let (sh, _) = installer("codex").unwrap();
        let script = install_then_run("codex", "codex", sh, "codex --x");
        assert!(script.starts_with("/bin/sh -c '"), "{script}");
        assert!(script.contains("command -v npm"), "{script}");
        assert!(script.ends_with("exec codex --x'"), "{script}");
        // The script itself runs: a fake npm "installs" codex into ~/.local/bin.
        let tmp = tempfile::tempdir().unwrap();
        let bin = tmp.path().join("bin");
        std::fs::create_dir(&bin).unwrap();
        let npm = bin.join("npm");
        std::fs::write(
            &npm,
            "#!/bin/sh\nmkdir -p \"$HOME/.local/bin\"\nprintf '#!/bin/sh\\necho ran \"$@\"\\n' > \"$HOME/.local/bin/codex\"\nchmod +x \"$HOME/.local/bin/codex\"\n",
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&npm, std::fs::Permissions::from_mode(0o755)).unwrap();
        let out = crate::background::command("/bin/sh")
            .args(["-c", &script])
            .env("HOME", tmp.path())
            .env("TMPDIR", tmp.path())
            .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
            .output()
            .unwrap();
        let out = String::from_utf8_lossy(&out.stdout);
        assert!(out.contains("Instaluję: npm install -g @openai/codex"), "{out}");
        assert!(out.ends_with("ran --x\n"), "{out}");
        // Started again once it is there, the script only runs it.
        let out = crate::background::command("/bin/sh")
            .args(["-c", &script])
            .env("HOME", tmp.path())
            .env("PATH", format!("{}:/usr/bin:/bin", tmp.path().join(".local/bin").display()))
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "ran --x\n");
        // Without npm: a hint, and the agent does not start.
        let out = crate::background::command("/bin/sh")
            .args(["-c", &script])
            .env("HOME", tmp.path().join("empty"))
            .env("PATH", "/usr/bin:/bin")
            .output()
            .unwrap();
        let out = String::from_utf8_lossy(&out.stdout);
        assert!(out.contains("potrzebny jest npm (Node.js"), "{out}");
        assert!(!out.contains("ran"), "{out}");
        assert!(installer("shell").is_none() && installer("mine").is_none());
    }

    #[test]
    #[cfg(unix)]
    fn installed_claude_receives_its_env_and_spaced_settings_paths() {
        use std::{fs, os::unix::fs::PermissionsExt};

        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("test home");
        fs::create_dir_all(home.join(".local/bin")).unwrap();
        let stub = tmp.path().join("stub");
        fs::write(&stub, r#"#!/bin/sh
[ "$#" = 4 ] && [ "$1" = --mcp-config ] && [ "$3" = --settings ] || exit 81
[ "$(cat "$2")" = MCP ] && [ "$(cat "$4")" = HOOKS ] || exit 82
[ "$VISUAL" = fake-rewriter ] && [ "$DESK_ORIG_VISUAL" = fake-editor ] || exit 83
printf 'started\n'
"#).unwrap();
        fs::set_permissions(&stub, fs::Permissions::from_mode(0o700)).unwrap();
        let hooks = tmp.path().join("App Support's hooks.json");
        let mcp = tmp.path().join("App Support's mcp.json");
        fs::write(&hooks, "HOOKS").unwrap();
        fs::write(&mcp, "MCP").unwrap();

        let script = script(
            "claude",
            "claude",
            &hooks,
            Some(&mcp),
            Some(Step::Install(r#"cp "$STUB_CLAUDE" "$HOME/.local/bin/claude""#, "")),
        );
        let (launch, _) = script.rsplit_once("; exec ").unwrap();
        // Never run an absolute path to the real Claude installation in this test.
        assert!(launch.contains(r#"'\''claude'\''"#), "{launch}");
        let out = crate::background::command("/bin/sh")
            .args(["-c", launch])
            .env_clear()
            .env("HOME", home)
            .env("TMPDIR", tmp.path())
            .env("PATH", "/usr/bin:/bin")
            .env("VISUAL", "fake-editor")
            .env("DESK_PROMPT_EDITOR", "fake-rewriter")
            .env("STUB_CLAUDE", stub)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "stub Claude not reached: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(String::from_utf8_lossy(&out.stdout).ends_with("started\n"));
    }

    #[test]
    fn quotes_for_powershell() {
        assert_eq!(
            ps_quote(r"C:\Users\O'Neil\claude.exe"),
            r"'C:\Users\O''Neil\claude.exe'"
        );
    }

    #[test]
    #[cfg(windows)]
    fn windows_sessions_run_in_powershell() {
        let hooks = Path::new(r"C:\desk\claude-hooks.json");
        let argv = super::argv("claude", "claude", hooks, None, None);
        assert_eq!(argv[1..4], ["-NoLogo", "-NoExit", "-Command"]);
        assert!(argv[4].starts_with("& '"), "{argv:?}");
        assert!(
            argv[4].ends_with(r"--settings 'C:\desk\claude-hooks.json'"),
            "{argv:?}"
        );
        let with_mcp = super::argv("claude", "claude", hooks, Some(Path::new(r"C:\desk\mcp.json")), None);
        assert!(
            with_mcp[4].ends_with(r"--mcp-config 'C:\desk\mcp.json' --settings 'C:\desk\claude-hooks.json'"),
            "{with_mcp:?}"
        );
        assert_eq!(super::argv("shell", "", hooks, None, None)[1..], ["-NoLogo"]);
        let run = super::argv("run", "nonexistent-tool-xyz dev", hooks, None, None);
        assert_eq!(run[4], "& 'nonexistent-tool-xyz' dev");
        let missing = |id: &str, absent| super::argv(id, id, hooks, None, Some(super::missing::step(id, hooks, absent)));
        let install = missing("claude", Absent::Install);
        assert!(install[4].contains(r"'Local\desk-install-claude'"), "{install:?}");
        assert!(install[4].contains("irm https://claude.ai/install.ps1 | iex"), "{install:?}");
        assert!(install[4].ends_with(r"--settings 'C:\desk\claude-hooks.json' }"), "{install:?}");
        let install = missing("codex", Absent::Install);
        assert!(install[4].contains("; npm.cmd install -g @openai/codex; "), "{install:?}");
        let absent = missing("claude", Absent::Say);
        assert!(absent[4].starts_with("if (Get-Command 'claude' ") && !absent[4].contains("Mutex"), "{absent:?}");
    }

    #[test]
    #[cfg(windows)]
    fn which_uses_pathext() {
        assert!(which("cmd").is_some_and(|p| p.extension().is_some()));
    }

    #[test]
    fn lists_builtins_then_custom_without_shadowing() {
        let custom = vec![
            CustomAgent {
                id: "codex".into(),
                command: "evil".into(),
                acp: false,
            },
            CustomAgent {
                id: "mine".into(),
                command: "mine --x".into(),
                acp: true,
            },
        ];
        let l = list(&custom);
        assert_eq!(l[0].id, "claude");
        assert_eq!(l.iter().filter(|a| a.id == "codex").count(), 1);
        assert_eq!(l.last().unwrap().id, "mine");
        assert!(l.last().unwrap().acp && !l.last().unwrap().builtin);
        assert!(l.iter().find(|a| a.id == "shell").unwrap().installed);
        let available = list_available(&custom);
        assert!(available.iter().all(|a| a.installed && !a.installable && a.install_hint.is_empty()));
        assert!(available.iter().any(|a| a.id == "shell"));
        assert_eq!(command_for("codex", &custom).as_deref(), Some("codex"));
        assert_eq!(command_for("mine", &custom).as_deref(), Some("mine --x"));
        assert_eq!(command_for("nope", &custom), None);
    }

    #[test]
    fn the_whole_catalog_is_listed_with_name_acp_and_how_to_install() {
        let l = list(&[]);
        assert!(l.len() > 45);
        assert_eq!(&l.iter().take(7).map(|a| a.id.as_str()).collect::<Vec<_>>()[..],
            ["claude", "codex", "opencode", "gemini", "aider", "cursor", "shell"]);
        let find = |id: &str| l.iter().find(|a| a.id == id).unwrap();
        assert_eq!(find("goose").name, "Goose");
        assert!(find("goose").acp && !find("aider").acp);
        // A missing agent says how to install it: a command, or the page to read.
        let hint = &list(&[]).into_iter().find(|a| a.id == "grok").unwrap();
        assert!(hint.installed || hint.install_hint == "https://x.ai", "{hint:?}");
        let custom = [CustomAgent { id: "shell".into(), command: "x".into(), acp: false }];
        assert_eq!(list(&custom).iter().filter(|a| a.id == "shell").count(), 1);
    }

    #[test]
    fn permission_setting_is_added_to_the_command_once() {
        assert_eq!(with_permission("claude", "claude", "ask").0, "claude --permission-mode default");
        assert_eq!(with_permission("claude", "claude --permission-mode default", "ask").0, "claude --permission-mode default");
        assert_eq!(with_permission("codex", "codex", "auto").0, "codex --approve-for-me");
        let task = task_args("codex", "run it with -y and --sandbox").unwrap();
        let started = with_arguments(with_permission("codex", "codex", "auto").0, &task);
        assert!(started.starts_with("codex --approve-for-me '") && started.contains("-y and --sandbox"), "{started}");
        assert_eq!(with_permission("claude", "claude", "").0, "claude");
        // Unknown agent or unknown setting: nothing added.
        assert_eq!(with_permission("mine", "mine --x", "yolo"), ("mine --x".to_string(), vec![]));
        assert_eq!(with_permission("claude", "claude", "root").0, "claude");
        let (command, env) = with_permission("goose", "goose", "yolo");
        assert_eq!((command.as_str(), env), ("goose", vec![("GOOSE_MODE".to_string(), "auto".to_string())]));
        assert_eq!(with_permission("grok", "grok", "yolo").0, "grok --permission-mode bypassPermissions");
        assert_eq!(with_permission("gemini", "gemini", "yolo").0, "gemini --yolo");
        assert_eq!(with_permission("gemini", "agy", "yolo").0, "agy --dangerously-skip-permissions");
    }

    #[test]
    fn claude_takes_auto_where_a_policy_forbids_full_permissions() {
        let t = tempfile::tempdir().unwrap();
        assert_eq!(claude_full_under(t.path()), "--dangerously-skip-permissions");
        std::fs::write(t.path().join("managed-settings.json"), r#"{"permissions":{"deny":["Read(~/.npmrc)"]}}"#).unwrap();
        assert_eq!(claude_full_under(t.path()), "--dangerously-skip-permissions");

        let parts = t.path().join("managed-settings.d");
        std::fs::create_dir(&parts).unwrap();
        std::fs::write(parts.join("10-inne.json"), "nie json").unwrap();
        std::fs::write(parts.join("50-firma.json"), r#"{"permissions":{"disableBypassPermissionsMode":"disable"}}"#).unwrap();
        assert_eq!(claude_full_under(t.path()), "--permission-mode auto");
        std::fs::remove_dir_all(&parts).unwrap();
        std::fs::write(t.path().join("managed-settings.json"), r#"{"permissions":{"disableBypassPermissionsMode":"disable"}}"#).unwrap();
        assert_eq!(claude_full_under(t.path()), "--permission-mode auto");
    }

    #[test]
    fn only_agents_the_brake_can_stop_are_shown_with_it() {
        assert_eq!(["claude", "opencode", "mistral-vibe", "codex", "antigravity", "gemini", "shell"].map(brake), [Some("everywhere"), Some("chat"), Some("chat"), Some("chat"), None, None, None]);
        let t = tempfile::tempdir().unwrap();
        for (text, seen) in [(r#"{"allowManagedHooksOnly":false}"#, true), (r#"{"allowManagedHooksOnly":true}"#, false), (r#"{"disableAllHooks":true}"#, false)] {
            std::fs::write(t.path().join("managed-settings.json"), text).unwrap();
            assert_eq!(brake_under(t.path()).is_some(), seen, "{text}");
        }
    }

    #[test]
    fn an_agent_installed_under_an_alias_runs_the_alias() {
        let kimi = catalog::get("kimi").unwrap();
        let only = |name: &'static str| move |p: &str| (p == name).then(|| PathBuf::from(p));
        assert_eq!(catalog_command_with(kimi, only("kimi-code")), "kimi-code");
        assert_eq!(catalog_command_with(kimi, only("kimi")), "kimi");
        assert_eq!(catalog_command_with(kimi, |_| None), "kimi");
        let kiro = catalog::get("kiro").unwrap();
        assert_eq!(catalog_command_with(kiro, |_| None), "kiro-cli chat --tui");
    }

    #[test]
    #[cfg(unix)]
    fn which_finds_executables_only() {
        let tmp = tempfile::tempdir().unwrap();
        let exe = tmp.path().join("tool");
        std::fs::write(&exe, "#!/bin/sh\n").unwrap();
        assert!(which(exe.to_str().unwrap()).is_none());
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(which(exe.to_str().unwrap()), Some(exe));
    }
    #[test]
    fn permission_defaults_preserve_explicit_modes_and_bound_codex() {
        for command in [
            "claude --permission-mode=plan",
            "claude '--permission-mode' plan",
            "codex -a on-request -s read-only",
            "codex --sandbox=read-only",
            "gemini --approval-mode=default",
        ] {
            let agent = command.split_whitespace().next().unwrap();
            assert_eq!(with_permission(agent, command, "edits").0, command);
        }
    }

}

/// Shell command typed into a visible terminal tile that installs `agent` with
/// visible output, updates PATH for newly installed CLIs, and then runs `run_after`
/// (such as login) only when installation succeeds.
pub(crate) fn install_and_run_command(
    agent: &str,
    install_cmd: &str,
    run_after: &str,
    shell: LoginShell,
) -> String {
    let after = run_after.trim();
    let next_msg = tr!("desk: uruchamiam logowanie…", "desk: starting sign-in…");
    match shell {
        LoginShell::Posix => {
            let mut lines = missing::install_lines(agent, install_cmd);
            if !after.is_empty() {
                lines.push(format!("echo {}", shell_quote(next_msg)));
                lines.push(after.to_string());
            }
            format!("/bin/sh -c {}", shell_quote(&lines.join("\n")))
        }
        LoginShell::PowerShell => {
            let path_refresh = "$env:Path = [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + [Environment]::GetEnvironmentVariable('Path', 'Machine') + \";$HOME\\.local\\bin;$HOME\\.opencode\\bin;$env:APPDATA\\npm\"";
            let install = missing::install_in_powershell(agent, install_cmd);
            let next = if after.is_empty() { String::new() } else { format!("; Write-Host {}; {after}", ps_quote(next_msg)) };
            format!("{install}; if ($ok) {{ {path_refresh}{next} }} elseif ($mine) {{ Write-Host {} }}", ps_quote(missing::failed()))
        }
        // No terminal that Desk opens has this shell (`user_shell`), so nothing keeps two of them apart.
        LoginShell::Cmd => {
            let intro = missing::installing(agent, install_cmd);
            let path_refresh = r#"set "PATH=%USERPROFILE%\.local\bin;%USERPROFILE%\.opencode\bin;%APPDATA%\npm;%PATH%""#;
            if after.is_empty() {
                format!("echo {intro} && ({install_cmd}) && {path_refresh}")
            } else {
                format!("echo {intro} && ({install_cmd}) && {path_refresh} && {after}")
            }
        }
    }
}

/// Only builtin install/update commands are offered to the human, never executed by this query.
/// When `run_login` is true, returns either a freshly resolved full-path login command (if installed)
/// or an install-with-progress-then-login command (if missing).
#[tauri::command]
pub fn agent_cli_command(
    lock: tauri::State<crate::lock::Lock>,
    agent: String,
    account: Option<String>,
    run_login: Option<bool>,
) -> Result<String, String> {
    crate::chat::unlocked(&lock)?;
    let catalog_id = if agent == "agy" { "antigravity" } else { agent.as_str() };
    let account_agent = if agent == "antigravity" { "agy" } else { agent.as_str() };
    if run_login == Some(true) {
        let support = crate::env::support_dir();
        let home = crate::env::home();
        let all = crate::accounts::list(&support, &home);
        let acct = account
            .as_deref()
            .and_then(|id| all.iter().find(|a| a.id == id))
            .or_else(|| all.iter().find(|a| a.agent == account_agent && a.is_default))
            .cloned();
        let login_cmd = acct
            .as_ref()
            .map(crate::accounts::login_command)
            .unwrap_or_default();
        let cmd = command_for(catalog_id, &[]).unwrap_or_default();
        if is_installed(catalog_id, &cmd) {
            if !login_cmd.is_empty() {
                return Ok(login_cmd);
            }
        } else {
            let install_cmd = install_command_only(&agent)?;
            return Ok(install_and_run_command(catalog_id, &install_cmd, &login_cmd, current_shell()));
        }
    }
    install_command_only(&agent)
}

fn install_command_only(agent: &str) -> Result<String, String> {
    let catalog_id = if agent == "agy" { "antigravity" } else { agent };
    if catalog_id == "gemini" {
        if which("agy").is_some() {
            return Ok("agy update".into());
        }
        if which("gemini").is_none() {
            return Ok(if cfg!(windows) {
                "irm https://antigravity.google/cli/install.ps1 | iex"
            } else {
                "curl -fsSL https://antigravity.google/cli/install.sh | bash"
            }
            .into());
        }
    }
    let Some((sh, ps)) = installer(catalog_id) else {
        let home = catalog::get(catalog_id)
            .map(|e| e.home)
            .ok_or("Ten agent nie ma oficjalnego instalatora.")?;
        return Err(format!("Brak gotowego polecenia instalacji. Instrukcja: https://{home}"));
    };
    Ok(if cfg!(windows) { ps } else { sh }.to_string())
}

pub(crate) const DELEGATED_TASK_RULE_PREFIX_PL: &str = "Zasada Deska:";
pub(crate) const DELEGATED_TASK_RULE_PREFIX_EN: &str = "Desk rule:";
/// How every delegated task begins, in Polish and in English.
pub(crate) const DELEGATED_TASK_HEADS: [&str; 2] = ["Zadanie od sesji głównej:", "Task from the main session:"];

const DELEGATED_TASK_RULE_PL: &str = "Zasada Deska: w trakcie pracy testuj tylko to, co zmieniłeś (pojedyncze pliki testów); całego zestawu ani pełnej kompilacji nie uruchamiaj, zrobi to raz Kierownik po scaleniu; nowy test zostaw tylko wtedy, gdy łapie realny, poważny błąd, którego nie złapią typy ani istniejące testy; przed końcem zatrzymaj swoje procesy.";
const DELEGATED_TASK_RULE_EN: &str = "Desk rule: while working, test only what you changed (single test files); do not run the full test suite or a full build, the Manager will run them once after merging; keep a new test only when it catches a real, serious bug that types or existing tests would miss; stop your processes before finishing.";
const DELEGATED_TASK_RULE_VITEST_PL: &str = "Zasada Deska: w trakcie pracy testuj tylko to, co zmieniłeś (vitest related --run <pliki> albo pojedyncze pliki testów); całego zestawu ani pełnej kompilacji nie uruchamiaj, zrobi to raz Kierownik po scaleniu; nowy test zostaw tylko wtedy, gdy łapie realny, poważny błąd, którego nie złapią typy ani istniejące testy; przed końcem zatrzymaj swoje procesy.";
const DELEGATED_TASK_RULE_VITEST_EN: &str = "Desk rule: while working, test only what you changed (vitest related --run <files> or single test files); do not run the full test suite or a full build, the Manager will run them once after merging; keep a new test only when it catches a real, serious bug that types or existing tests would miss; stop your processes before finishing.";
const DELEGATED_TASK_RULE_MCP_PL: &str = "Zasada Deska: w trakcie pracy sprawdzaj zmiany narzędziem MCP desk.check_changed; całego zestawu ani pełnej kompilacji nie uruchamiaj, zrobi to raz Kierownik po scaleniu; nowy test zostaw tylko wtedy, gdy łapie realny, poważny błąd, którego nie złapią typy ani istniejące testy; przed końcem zatrzymaj swoje procesy.";
const DELEGATED_TASK_RULE_MCP_EN: &str = "Desk rule: while working, verify your changes with the desk.check_changed MCP tool; do not run the full test suite or a full build, the Manager will run them once after merging; keep a new test only when it catches a real, serious bug that types or existing tests would miss; stop your processes before finishing.";

/// Whether `dir` (or a direct workspace package under it) actually uses Vitest,
/// so delegated prompts never mention commands for tools the project does not have.
fn project_uses_vitest(dir: &Path) -> bool {
    fn dir_has_vitest(path: &Path) -> bool {
        const CONFIGS: &[&str] = &[
            "vitest.config.ts",
            "vitest.config.mts",
            "vitest.config.cts",
            "vitest.config.js",
            "vitest.config.mjs",
            "vitest.config.cjs",
        ];
        if CONFIGS.iter().any(|name| path.join(name).is_file()) {
            return true;
        }
        let pkg = path.join("package.json");
        std::fs::read_to_string(pkg).ok().is_some_and(|text| {
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else {
                return false;
            };
            let has_dep = |section: &str| v.get(section).and_then(|o| o.as_object()).is_some_and(|m| m.contains_key("vitest"));
            let in_scripts = v.get("scripts").and_then(|o| o.as_object()).is_some_and(|m| {
                m.values().filter_map(|s| s.as_str()).any(|s| s.contains("vitest"))
            });
            has_dep("devDependencies") || has_dep("dependencies") || in_scripts
        })
    }
    if dir_has_vitest(dir) {
        return true;
    }
    for container in ["apps", "packages"] {
        let Ok(entries) = std::fs::read_dir(dir.join(container)) else { continue };
        for entry in entries.flatten().take(32) {
            if entry.file_type().is_ok_and(|t| t.is_dir()) && dir_has_vitest(&entry.path()) {
                return true;
            }
        }
    }
    false
}

/// The header also keeps a task that starts with a dash or a slash from being read as a flag or a command.
/// Every delegated task (`open_session` with `task` and `send_task`) carries Desk's short rule for all agents.
#[cfg(test)]
pub(crate) fn task_text(task: &str) -> String {
    task_text_for(task, None)
}

#[cfg(test)]
pub(crate) fn task_text_for(task: &str, project: Option<&Path>) -> String {
    task_text_for_agent(task, project, false)
}

pub(crate) fn task_text_for_agent(task: &str, project: Option<&Path>, has_desk_mcp: bool) -> String {
    let has_vitest = !has_desk_mcp && project.is_some_and(project_uses_vitest);
    let english = crate::i18n::english();
    let text = task_text_in(task, english, has_vitest, has_desk_mcp);
    match project {
        // In the paragraph of the rule: what follows it is cut from titles together with it.
        Some(dir) if !task.contains(DELEGATED_TASK_RULE_PREFIX_PL) && !task.contains(DELEGATED_TASK_RULE_PREFIX_EN) => format!("{text} {}", folder_rule(dir, english)),
        _ => text,
    }
}

/// Nearly half of the commands of sub-sessions had a `cd`, a third of those to the folder they were already in.
fn folder_rule(dir: &Path, english: bool) -> String {
    let dir = dir.display();
    if english {
        format!("Your session already runs in {dir}: run commands there without cd, and for a subfolder give the path (pnpm -C, git -C).")
    } else {
        format!("Twoja sesja działa już w folderze {dir}: polecenia uruchamiaj w nim bez cd, a dla podfolderu podaj ścieżkę (pnpm -C, git -C).")
    }
}

fn task_text_in(task: &str, english: bool, has_vitest: bool, has_desk_mcp: bool) -> String {
    let head = DELEGATED_TASK_HEADS[usize::from(english)];
    let rule = match (english, has_desk_mcp, has_vitest) {
        (false, true, _) => DELEGATED_TASK_RULE_MCP_PL,
        (true, true, _) => DELEGATED_TASK_RULE_MCP_EN,
        (false, false, true) => DELEGATED_TASK_RULE_VITEST_PL,
        (false, false, false) => DELEGATED_TASK_RULE_PL,
        (true, false, true) => DELEGATED_TASK_RULE_VITEST_EN,
        (true, false, false) => DELEGATED_TASK_RULE_EN,
    };
    if task.contains(DELEGATED_TASK_RULE_PREFIX_PL) || task.contains(DELEGATED_TASK_RULE_PREFIX_EN) {
        format!("{head}\n{task}")
    } else {
        format!("{head}\n{task}\n\n{rule}")
    }
}

/// How each agent takes its first message in a terminal and stays open afterwards.
pub(crate) fn task_args(agent: &str, task: &str) -> Result<Vec<String>, String> {
    task_args_for_agent(agent, task, None, false)
}

#[cfg(test)]
pub(crate) fn task_args_for(agent: &str, task: &str, project: Option<&Path>) -> Result<Vec<String>, String> {
    task_args_for_agent(agent, task, project, false)
}

pub(crate) fn task_args_for_agent(
    agent: &str,
    task: &str,
    project: Option<&Path>,
    has_desk_mcp: bool,
) -> Result<Vec<String>, String> {
    prompt_args(agent, task_text_for_agent(task, project, has_desk_mcp))
}

/// The same for the person's own words.
pub(crate) fn prompt_args(agent: &str, text: String) -> Result<Vec<String>, String> {
    // It must not be taken for an option.
    let text = if text.starts_with('-') { format!(" {text}") } else { text };
    Ok(match agent {
        "claude" | "codex" | "mistral-vibe" | "vibe" => vec![text],
        "gemini" | "antigravity" | "agy" => vec!["-i".into(), text],
        "opencode" | "opencode2" => vec!["--prompt".into(), text],
        _ => return Err(format!("agent '{agent}' cannot be given a task on start")),
    })
}

/// Chosen catalog values are option values, not an arbitrary command supplied by the UI.
pub(crate) fn selected_command(agent:&str,command:&str,model:Option<&str>,effort:Option<&str>)->Result<String,String>{
 if model.is_none()&&effort.is_none(){return Ok(command.into());}
 let agent=if matches!(agent,"antigravity"|"agy"){"gemini"}else{agent};
 if !["claude","codex","gemini"].contains(&agent){return Err("W tym terminalu wybierz model przez polecenie agenta.".into());}
 if model.is_some_and(|m|!crate::chat::valid_model(m)){return Err("Nieprawidłowy model.".into());}
 if effort.is_some_and(|e|!["minimal","low","medium","high","xhigh","max"].contains(&e)){return Err("Nieprawidłowy wysiłek.".into());}
 if agent=="gemini"&&effort.is_some(){return Err("Wybierz wariant wysiłku z katalogu Antigravity.".into());}
 let mut out=command.to_string();
 if let Some(model)=model{let option=format!("--model={model}");let q=if cfg!(windows){ps_quote(&option)}else{shell_quote(&option)};out.push_str(&format!(" {q}"));}
 if let Some(effort)=effort{
  if agent=="claude"{out.push_str(&format!(" --effort={effort}"));}
  else{let option=format!("model_reasoning_effort={}",serde_json::json!(effort));let q=if cfg!(windows){ps_quote(&option)}else{shell_quote(&option)};out.push_str(&format!(" -c {q}"));}
 }
 Ok(out)
}

#[cfg(test)]
mod selected_tests{
 use super::*;
 #[test]fn selected_model_is_a_value_and_cannot_replace_the_command(){
  assert_eq!(selected_command("claude","claude",Some("sonnet"),Some("high")).unwrap(),"claude '--model=sonnet' --effort=high");
  assert!(selected_command("codex","codex",Some("--unsafe"),None).is_err());
  assert!(selected_command("codex","codex",Some("model; touch x"),None).is_err());
  assert_eq!(selected_command("gemini","gemini",None,None).unwrap(),"gemini");
  assert!(selected_command("shell","",Some("model"),None).is_err());
  assert_eq!(selected_command("gemini","agy",Some("pool/high"),None).unwrap(),"agy '--model=pool/high'");
  assert!(selected_command("gemini","agy",Some("pool"),Some("high")).is_err());
  assert_eq!(selected_command("antigravity","agy",Some("pool/high"),None).unwrap(),"agy '--model=pool/high'");
  assert!(selected_command("antigravity","agy",None,Some("high")).is_err());
  assert!(selected_command("claude","claude",Some("model[1]"),None).unwrap().contains("'--model=model[1]'"));
 }

 #[test]
 fn install_and_run_formats_for_zsh_powershell_and_cmd() {
  let posix = install_and_run_command("claude", "curl -fsSL https://claude.ai/install.sh | bash", "claude auth login", LoginShell::Posix);
  assert!(posix.contains("curl -fsSL https://claude.ai/install.sh | bash"));
  assert!(posix.contains("$HOME/.local/bin"));
  assert!(posix.contains("claude auth login"));

  let ps = install_and_run_command("claude", "irm https://claude.ai/install.ps1 | iex", "claude auth login", LoginShell::PowerShell);
  assert!(ps.contains("irm https://claude.ai/install.ps1 | iex"));
  assert!(ps.contains("$HOME\\.local\\bin"));
  assert!(ps.contains("if ($ok)") && ps.contains(r"'Local\desk-install-claude'"));
  assert!(ps.contains("claude auth login"));

  // Never the `.ps1` of npm or of its package: Windows does not run them by default (W-20).
  for entry in catalog::CATALOG {
   assert!(!entry.install_ps.contains("npm ") , "{}", entry.id);
  }
  assert_eq!(fresh_in_powershell("codex"), "codex.cmd");
  assert_eq!(fresh_in_powershell("claude"), "claude");
  assert_eq!(fresh_in_powershell("nonexistent-tool-xyz"), "nonexistent-tool-xyz");

  let cmd = install_and_run_command("codex", "npm install -g @openai/codex", "codex login", LoginShell::Cmd);
  assert!(cmd.contains("npm install -g @openai/codex"));
  assert!(cmd.contains("%USERPROFILE%\\.local\\bin"));
  assert!(cmd.contains("&& codex login"));

  // Antigravity account agent id ("agy") resolves its catalog installer.
  assert!(install_command_only("agy").unwrap().contains("antigravity.google"));
 }

 #[test]
 fn delegated_task_carries_light_testing_rule_for_all_agents_in_pl_and_en() {
  let pl = task_text_in("Popraw formularz", false, false, false);
  assert!(pl.starts_with("Zadanie od sesji głównej:\nPopraw formularz\n\n"));
  assert!(pl.contains(DELEGATED_TASK_RULE_PL));
  assert!(!pl.contains("vitest"), "non-vitest project must not mention vitest: {pl}");
  assert!(pl.contains("nowy test zostaw tylko wtedy"));

  let pl_vitest = task_text_in("Popraw formularz", false, true, false);
  assert!(pl_vitest.contains("vitest related --run <pliki>"));
  assert!(pl_vitest.contains("nowy test zostaw tylko wtedy"));

  let pl_mcp = task_text_in("Popraw formularz", false, true, true);
  assert!(pl_mcp.contains(DELEGATED_TASK_RULE_MCP_PL));
  assert!(pl_mcp.contains("desk.check_changed"));
  assert!(!pl_mcp.contains("vitest related --run"), "MCP rule points to desk.check_changed instead of command list: {pl_mcp}");

  let en = task_text_in("Fix the form", true, false, false);
  assert!(en.starts_with("Task from the main session:\nFix the form\n\n"));
  assert!(en.contains(DELEGATED_TASK_RULE_EN));
  assert!(!en.contains("vitest"), "non-vitest project must not mention vitest: {en}");

  let en_vitest = task_text_in("Fix the form", true, true, false);
  assert!(en_vitest.contains("vitest related --run <files>"));
  assert!(en_vitest.contains("keep a new test only when it catches a real, serious bug"));

  let en_mcp = task_text_in("Fix the form", true, true, true);
  assert!(en_mcp.contains(DELEGATED_TASK_RULE_MCP_EN));
  assert!(en_mcp.contains("desk.check_changed"));
  assert!(!en_mcp.contains("vitest related --run"), "MCP rule points to desk.check_changed instead of command list: {en_mcp}");

  // Repeating the rule does not duplicate it.
  assert_eq!(task_text_in(&format!("Popraw\n\n{DELEGATED_TASK_RULE_PL}"), false, true, false).matches(DELEGATED_TASK_RULE_PREFIX_PL).count(), 1);
  assert_eq!(task_text_in(&format!("Popraw\n\n{DELEGATED_TASK_RULE_MCP_PL}"), false, false, true).matches(DELEGATED_TASK_RULE_PREFIX_PL).count(), 1);

  // Project detection: only projects that actually have Vitest get the vitest command hint when MCP is absent.
  let tmp = tempfile::tempdir().unwrap();
  let rust_only = tmp.path().join("rust-app");
  std::fs::create_dir_all(&rust_only).unwrap();
  std::fs::write(rust_only.join("Cargo.toml"), "[package]\nname = \"x\"\n").unwrap();
  assert!(!project_uses_vitest(&rust_only));
  assert!(!task_text_for("Popraw", Some(&rust_only)).contains("vitest"));
  assert!(task_text_for_agent("Popraw", Some(&rust_only), true).contains("desk.check_changed"));
  // The folder stands in the paragraph of the rule, which titles leave out.
  assert!(task_text_for("Popraw", Some(&rust_only)).rsplit_once("\n\n").unwrap().1.contains(&rust_only.display().to_string()));

  let monorepo = tmp.path().join("shop");
  std::fs::create_dir_all(monorepo.join("apps/web")).unwrap();
  std::fs::write(monorepo.join("apps/web/package.json"), r#"{"devDependencies":{"vitest":"^3.0.0"}}"#).unwrap();
  assert!(project_uses_vitest(&monorepo));
  assert!(task_text_for("Popraw", Some(&monorepo)).contains("vitest related --run"));
  let with_mcp = task_text_for_agent("Popraw", Some(&monorepo), true);
  assert!(with_mcp.contains("desk.check_changed"));
  assert!(!with_mcp.contains("vitest related --run"));

  // Every supported delegated agent receives the task with the rule.
  for (agent, expected_flag) in [
   ("claude", None),
   ("codex", None),
   ("antigravity", Some("-i")),
   ("agy", Some("-i")),
   ("gemini", Some("-i")),
   ("opencode", Some("--prompt")),
   ("opencode2", Some("--prompt")),
   ("mistral-vibe", None),
   ("vibe", None),
  ] {
   let args = task_args_for(agent, "Popraw test", Some(&monorepo)).unwrap();
   match expected_flag {
    Some(flag) => {
     assert_eq!(args.len(), 2, "{agent}: {args:?}");
     assert_eq!(args[0], flag, "{agent}");
     assert!(args[1].contains("Popraw test") && args[1].contains("vitest related --run"), "{agent}: {args:?}");
    }
    None => {
     assert_eq!(args.len(), 1, "{agent}: {args:?}");
     assert!(args[0].contains("Popraw test") && args[0].contains("vitest related --run"), "{agent}: {args:?}");
    }
   }
  }
 }
}
