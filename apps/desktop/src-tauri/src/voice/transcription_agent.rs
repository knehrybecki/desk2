use crate::automations::{CommandOutput, resolve_npm_shim, run_command_with_timeout};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

const TIMEOUT: Duration = Duration::from_secs(120);
const MAX_OUTPUT_BYTES: usize = 128 * 1024;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SummaryAgent {
    #[default]
    Local,
    Claude,
    Codex,
    Antigravity,
}

impl SummaryAgent {
    pub fn id(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
        }
    }

    fn cli(self) -> Option<(&'static str, Vec<String>)> {
        let (program, flags) = match self {
            Self::Local => return None,
            Self::Claude => (
                crate::env::claude_bin(),
                ["-p", "--no-session-persistence"]
                    .into_iter()
                    .chain(crate::chat::claude_trust_flags(true).iter().copied())
                    .chain(crate::chat::CLAUDE_NO_TOOLS.iter().copied())
                    .collect::<Vec<_>>(),
            ),
            Self::Codex => (
                "codex",
                // Keep account authentication while excluding user config and its extensions.
                vec![
                    "exec",
                    "--ephemeral",
                    "--skip-git-repo-check",
                    "--ignore-user-config",
                    "--ignore-rules",
                    "--sandbox",
                    "read-only",
                    "--disable",
                    "shell_tool",
                    "--disable",
                    "hooks",
                    "--disable",
                    "plugins",
                    "--disable",
                    "apps",
                    "-c",
                    "approval_policy='never'",
                    "-c",
                    "web_search='disabled'",
                    "-c",
                    "mcp_servers={}",
                    "-",
                ],
            ),
            Self::Antigravity => (
                "agy",
                vec![
                    "--print=",
                    "--input-format=stream-json",
                    "--output-format=stream-json",
                    "--no-server",
                    "--mode=plan",
                    "--sandbox",
                    "--disable-slash-commands",
                ],
            ),
        };
        let mut args: Vec<String> = flags.into_iter().map(String::from).collect();
        if self == Self::Antigravity {
            let deny = [
                "command",
                "execute_url",
                "mcp",
                "read_file",
                "read_url",
                "unsandboxed",
                "write_file",
            ]
            .map(|action| format!("{action}(*)"));
            let settings = json!({
                "toolPermission": "strict",
                "allowNonWorkspaceAccess": false,
                "permissions": { "deny": deny, "allow": [], "ask": [] }
            });
            args.extend(["--settings".into(), settings.to_string()]);
        }
        Some((program, args))
    }

    fn quick_flags(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &["--model", "haiku"],
            Self::Codex => &["-c", "model_reasoning_effort='low'"],
            Self::Local | Self::Antigravity => &[],
        }
    }

    fn input(self, prompt: String) -> String {
        if self == Self::Antigravity {
            let event = json!({ "event": "user", "message": { "content": prompt } });
            format!("{event}\n")
        } else {
            prompt
        }
    }

    fn response(self, output: &str) -> Result<String, String> {
        let text = if self == Self::Antigravity {
            // Progress events can contain prompt text and partial answers. Use only a
            // successful final result, even if the CLI itself exits successfully.
            output
                .lines()
                .rev()
                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .find(|event| event["event"] == "result")
                .filter(|event| event["result"]["status"] == "SUCCESS")
                .and_then(|event| event["result"]["response"].as_str().map(str::to_owned))
                .ok_or_else(|| {
                    tr!(
                        "Antigravity nie zwrócił poprawnego wyniku.",
                        "Antigravity did not return a successful result."
                    )
                    .to_string()
                })?
        } else {
            output.to_owned()
        };
        let text = text.trim();
        if text.is_empty() {
            return Err(tr!(
                "Agent zwrócił pustą odpowiedź.",
                "The agent returned an empty response."
            )
            .into());
        }
        Ok(text.to_owned())
    }
}

pub fn run_cli_readonly(
    support: &Path,
    agent: SummaryAgent,
    prompt: String,
) -> Result<String, String> {
    run_cli(support, agent, None, &[], TIMEOUT, prompt, crate::agents::which)
}

/// One short answer from a small, quick model on the account of the conversation. No tools and no project.
pub fn run_cli_short(support: &Path, agent: SummaryAgent, account: Option<&str>, prompt: String) -> Result<String, String> {
    run_cli(support, agent, account, agent.quick_flags(), Duration::from_secs(45), prompt, crate::agents::which)
}

fn run_cli(
    support: &Path,
    agent: SummaryAgent,
    account: Option<&str>,
    extra: &[&str],
    timeout: Duration,
    prompt: String,
    find_bin: impl Fn(&str) -> Option<PathBuf>,
) -> Result<String, String> {
    let (program, mut args) = agent
        .cli()
        .ok_or("Podsumowanie lokalne nie wymaga agenta.")?;
    // Codex reads the prompt after its last argument, "-".
    let end = args.len() - usize::from(args.last().is_some_and(|arg| arg == "-"));
    args.splice(end..end, extra.iter().map(|arg| arg.to_string()));
    let bin = find_bin(program)
        .and_then(|bin| std::path::absolute(bin).ok())
        .ok_or_else(|| format!("Nie znaleziono programu agenta: {program}"))?;
    let (bin, args) = resolve_npm_shim(&bin, &args, find_bin);
    let workspace = tempfile::tempdir().map_err(|e| e.to_string())?;
    let env = crate::accounts::env_for(support, &crate::env::home(), agent.id(), account)?;
    let mut cmd = Command::new(bin);
    // Keep transcript text out of argv and out of any project workspace.
    cmd.args(args).current_dir(workspace.path());
    // As in a chat: with an API account no other key inherited by Desk may win over the chosen one.
    crate::accounts::api_keys::apply_process_env(&mut cmd, &env);
    if agent == SummaryAgent::Antigravity {
        cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    }

    match run_command_with_timeout(
        program,
        cmd,
        Some(agent.input(prompt)),
        timeout,
        MAX_OUTPUT_BYTES,
    )? {
        CommandOutput::Ok {
            stdout,
            stdout_truncated: false,
        } => agent.response(&stdout),
        CommandOutput::Ok { .. } => Err(tr!(
            "Odpowiedź agenta przekroczyła limit rozmiaru.",
            "The agent response exceeded the size limit."
        )
        .into()),
        // CLI diagnostics can contain transcript text. Keep them out of the UI and logs.
        CommandOutput::Failed { code, .. } => {
            Err(format!("Agent {} zwrócił błąd (kod {code}).", agent.id()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_uses_ephemeral_read_only_stdin() {
        let (program, args) = SummaryAgent::Codex.cli().unwrap();
        assert_eq!(program, "codex");
        assert_eq!(args[0], "exec");
        assert_eq!(args.last().unwrap(), "-");
        for flag in [
            "--ephemeral",
            "--ignore-user-config",
            "--skip-git-repo-check",
        ] {
            assert!(args.iter().any(|arg| arg == flag));
        }
        for pair in [
            ["--sandbox", "read-only"],
            ["--disable", "shell_tool"],
            ["-c", "approval_policy='never'"],
            ["-c", "mcp_servers={}"],
        ] {
            assert!(args.windows(2).any(|args| args == pair));
        }
        let prompt = "Tytuł\n[00:00] Protokół";
        assert_eq!(SummaryAgent::Codex.input(prompt.into()), prompt);
        assert_eq!(SummaryAgent::Codex.response(" Tekst\n").unwrap(), "Tekst");
    }

    #[test]
    fn antigravity_uses_session_permissions_and_streamed_input() {
        let agent = SummaryAgent::Antigravity;
        let (program, args) = agent.cli().unwrap();
        assert_eq!(program, "agy");
        for flag in [
            "--print=",
            "--input-format=stream-json",
            "--output-format=stream-json",
            "--no-server",
            "--disable-slash-commands",
        ] {
            assert!(args.iter().any(|arg| arg == flag));
        }
        let index = args.iter().position(|arg| arg == "--settings").unwrap();
        let settings: Value = serde_json::from_str(&args[index + 1]).unwrap();
        assert_eq!(settings["toolPermission"], "strict");
        assert_eq!(settings["allowNonWorkspaceAccess"], false);
        assert_eq!(settings["permissions"]["allow"], json!([]));
        assert_eq!(settings["permissions"]["deny"].as_array().unwrap().len(), 7);
        let prompt = "Tytuł\n[00:00] \"Zapis rozmowy\"";
        let input = agent.input(prompt.into());
        assert!(input.ends_with('\n'));
        assert_eq!(input.lines().count(), 1);
        let event: Value = serde_json::from_str(&input).unwrap();
        assert_eq!(event["event"], "user");
        assert_eq!(event["message"]["content"], prompt);
    }

    #[test]
    fn antigravity_requires_a_final_success_with_nonempty_text() {
        let agent = SummaryAgent::Antigravity;
        let progress = r#"{"event":"step_update","step_update":{"text_delta":"draft"}}"#;
        let result = r#"{"event":"result","result":{"status":"SUCCESS","response":"{\"overview\":\"Gotowe\"}"}}"#;
        assert_eq!(
            agent.response(&format!("{progress}\n{result}\n")).unwrap(),
            r#"{"overview":"Gotowe"}"#
        );
        assert!(agent.response(progress).is_err());
        assert!(
            agent
                .response(r#"{"event":"result","result":{"status":"SUCCESS","response":" "}}"#)
                .is_err()
        );
        assert!(agent.response(r#"{"event":"result","result":{"status":"ERROR","response":"partial","error":"private"}}"#).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn new_providers_receive_transcript_on_stdin_and_return_only_the_answer() {
        use std::{fs, os::unix::fs::PermissionsExt};

        let support = tempfile::tempdir().unwrap();
        let script = support.path().join("summary-cli");
        fs::write(&script, r#"#!/bin/sh
set -eu
[ -z "$(ls -A)" ]
case "$*" in *transcript-marker*) exit 7 ;; esac
input=$(cat)
case "$1" in
    exec)
        [ "$input" = "transcript-marker" ]
        printf '%s\n' '{"overview":"codex"}'
        ;;
    --print=)
        [ "$AGY_CLI_DISABLE_AUTO_UPDATE" = "true" ]
        [ "$input" = '{"event":"user","message":{"content":"transcript-marker"}}' ]
        printf '%s\n' '{"event":"step_update","step_update":{"text_delta":"draft"}}'
        printf '%s\n' '{"event":"result","result":{"status":"SUCCESS","response":"{\"overview\":\"antigravity\"}"}}'
        ;;
    *) exit 8 ;;
esac
printf '%s\n' 'debug output' >&2
"#).unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
        for (agent, executable) in [
            (SummaryAgent::Codex, "codex"),
            (SummaryAgent::Antigravity, "agy"),
        ] {
            let reply = run_cli(
                support.path(),
                agent,
                None,
                agent.quick_flags(),
                TIMEOUT,
                "transcript-marker".into(),
                |program| {
                    assert_eq!(program, executable);
                    Some(script.clone())
                },
            )
            .unwrap();
            assert_eq!(reply, json!({ "overview": agent.id() }).to_string());
        }
    }
}
