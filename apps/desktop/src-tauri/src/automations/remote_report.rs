//! A fixed, opted-in SSH repository report, not a remote agent or command loop.
use super::Bot;
use crate::servers::{ServerHost, ServerInventory};
use std::path::Path;
use std::time::Duration;

pub fn args(bot: &Bot, inventory: &ServerInventory) -> Result<Vec<String>, String> {
    super::channels::validate_bot(&bot.spec)?;
    let host = inventory
        .hosts
        .iter()
        .find(|h| h.alias == bot.spec.host)
        .ok_or("Host SSH nie jest już zapisany w Desku.")?;
    target_args(bot, host)
}
fn target_args(bot: &Bot, host: &ServerHost) -> Result<Vec<String>, String> {
    let name = host.host_name.as_deref().unwrap_or(&host.alias);
    let valid = |s: &str| {
        !s.is_empty()
            && !s.starts_with('-')
            && s.len() <= 253
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
    };
    if !valid(name)
        || host.user.as_ref().is_some_and(|u| !valid(u))
        || host.proxy_jump.is_some()
        || host.port == 0
    {
        return Err("Raport SSH wymaga zwykłego zapisanego hosta bez ProxyJump.".into());
    }
    let mut out: Vec<String> = vec![
        "-T",
        "-S",
        "none",
        "-F",
        if cfg!(windows) { "NUL" } else { "/dev/null" },
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "PermitLocalCommand=no",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "LogLevel=ERROR",
        "-p",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    out.push(host.port.to_string());
    if let Some(path) = &host.identity_file {
        if path.chars().any(char::is_control) {
            return Err("Nieprawidłowa ścieżka klucza SSH.".into());
        }
        out.extend(["-i".into(), path.clone()]);
    }
    if let Some(user) = &host.user {
        out.extend(["-l".into(), user.clone()]);
    }
    let root = crate::tmux::shell_quote(&bot.spec.project_path);
    // Read-only: index, working tree (tracked and untracked files) and history.
    // No submodules, fsmonitor, untracked cache, hooks, pager, signature program,
    // external diff/textconv or index writes (--no-optional-locks).
    let git = format!(
        "git --no-pager --no-optional-locks -c core.fsmonitor=false -c core.untrackedCache=false -c core.hooksPath=/dev/null -C {root}"
    );
    let status = format!(
        "{git} status --porcelain=v1 --untracked-files=normal --ignore-submodules=all --no-renames"
    );
    let log = format!("{git} log -10 --no-show-signature --format='%h %s' --no-decorate");
    out.extend([
        "--".into(),
        name.into(),
        format!(
            "echo '## Zmiany (indeks i drzewo robocze)' && {status} && echo '## Ostatnie commity' && {log}"
        ),
    ]);
    Ok(out)
}
pub fn read(support: &Path, bot: &Bot) -> Result<String, String> {
    let inventory = crate::servers::load_inventory(&support.join("servers.json"))?;
    let arguments = args(bot, &inventory)?;
    let mut cmd = crate::background::command(super::resolve_executable("ssh"));
    cmd.args(arguments);
    match super::run_command_with_timeout("SSH", cmd, None, Duration::from_secs(30), 32768)? {
        super::CommandOutput::Ok { stdout, .. } => Ok(super::redact(&stdout)),
        super::CommandOutput::Failed { code, .. } => Err(format!(
            "Raport SSH nie powiódł się (kod {code}). Sprawdź host, zapisany klucz hosta i dostęp do repozytorium."
        )),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ssh_uses_only_registered_host_and_fixed_read_only_commands() {
        let bot = Bot {
            id: "b".into(),
            created_ms: 0,
            consecutive_empty_runs: 0,
            pause_reason: None,
            waiting_limit: None,
            spec: super::super::BotSpec {
                name: "Test".into(),
                host: "reports".into(),
                project_path: "/srv/it's a project".into(),
                remote_report: true,
                permissions: super::super::Permissions {
                    mode: super::super::PermissionMode::Read,
                    allowed_tools: vec![],
                },
                ..Default::default()
            },
        };
        let inv: ServerInventory=serde_json::from_str(r#"{"hosts":[{"alias":"reports","hostName":"reports.example.test","port":22}],"knownHostsCount":1}"#).unwrap();
        let a = args(&bot, &inv).unwrap();
        assert!(a.contains(&"StrictHostKeyChecking=yes".into()));
        assert!(a.contains(&"BatchMode=yes".into()));
        let script = a.last().unwrap();
        // Working-tree changes are part of the report, not only the index and history.
        assert!(script.contains(
            "status --porcelain=v1 --untracked-files=normal --ignore-submodules=all --no-renames"
        ));
        assert!(script.contains("log -10 --no-show-signature"));
        assert!(script.contains("--no-optional-locks"));
        assert!(!script.contains("reset"));
        assert!(!script.contains("checkout"));
        assert!(!script.contains(" add "));
        assert!(script.contains("core.fsmonitor=false"));
        assert!(script.contains("core.untrackedCache=false"));
        assert!(script.contains("core.hooksPath=/dev/null"));
        assert!(args(&bot, &ServerInventory::default()).is_err());
        let mut denied = bot.clone();
        denied.spec.remote_report = false;
        assert!(args(&denied, &inv).is_err());
    }
}
