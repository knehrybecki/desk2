//! Process-scoped computer tools, without changing user CLI configuration.
use super::*;
use std::{process::Command, sync::Weak};

/// Where Antigravity looks for tool servers in a folder of its work.
const AGY_CONFIG: &str = ".agents/mcp_config.json";
/// One name for all runs, because Antigravity keeps a folder for every name it has seen. Not the name that its chats
/// have: those get other tools of Desk.
const AGY_SERVER: &str = "desk-run";

/// Deletes the settings that a session had. Those of Antigravity lie in a folder of their own; it goes too, unless the
/// agent has put something there.
pub(super) fn forget_config(path: &Path) {
    let _ = std::fs::remove_file(path);
    if path.ends_with(AGY_CONFIG) {
        for dir in path.ancestors().skip(1).take(2) {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

/// The same for the folder of a run that a crash has left behind.
pub(super) fn forget_run_folder(dir: &Path) {
    forget_config(&dir.join(AGY_CONFIG));
}

pub(crate) struct ComputerSession {
    registration: SessionRegistration,
    engine: Weak<McpEngine>,
    slug: String,
}
impl ComputerSession {
    pub(crate) fn apply_env(&self, command: &mut Command) {
        command.envs(self.registration.env.iter().map(|(k, v)| (k, v)));
    }
    /// Only this run's generated, in-memory token; no ambient environment or
    /// user credential files are read to sanitize a run summary.
    pub(crate) fn redact_output(&self, text: &str) -> String {
        let token = self
            .registration
            .env
            .iter()
            .find_map(|(key, value)| (*key == "DESK_MCP_TOKEN").then_some(value.as_str()));
        automations::redact_with_session(text, token)
    }
    pub(crate) fn arguments(&self) -> Vec<String> {
        let mut args = Vec::new();
        if let Some(path) = &self.registration.claude_config {
            args.extend(["--mcp-config".into(), path.to_string_lossy().into_owned()]);
        }
        args.extend(self.registration.args.iter().cloned());
        args
    }
    pub(crate) fn apply(&self, command: &mut Command) {
        self.apply_env(command);
        command.args(self.arguments());
    }
    pub(crate) fn revoke(&self) {
        if let Some(engine) = self.engine.upgrade() {
            engine.unregister_session(&self.slug);
        }
    }
}
impl Drop for ComputerSession {
    fn drop(&mut self) {
        self.revoke();
    }
}

impl McpEngine {
    /// Headless callers receive only computer_control, not the general Desk API.
    /// Read-only callers do not register this endpoint at all.
    /// `bot`: the bot whose routine this is. It also works in the browser of that bot.
    pub(crate) fn register_computer_session(
        self: &Arc<Self>,
        agent: &str,
        project: &str,
        read: bool,
        bot: Option<&str>,
    ) -> Result<Option<ComputerSession>, String> {
        if read || !REGISTERED_AGENTS.contains(&agent) {
            return Ok(None);
        }
        self.open_computer_session(agent, project, bot)
    }

    /// The same for a run of a bot or an automation. Here Antigravity has these tools too, but only with full access:
    /// with "ask" it would end its run at the first of them, because nobody can agree.
    pub(crate) fn register_run_session(
        self: &Arc<Self>,
        agent: &str,
        project: &str,
        mode: automations::PermissionMode,
        bot: &str,
    ) -> Result<Option<ComputerSession>, String> {
        use automations::PermissionMode::{Read, Yolo};
        if agent == "agy" {
            return if mode == Yolo { self.open_computer_session(agent, project, Some(bot)) } else { Ok(None) };
        }
        self.register_computer_session(agent, project, mode == Read, Some(bot))
    }

    fn open_computer_session(
        self: &Arc<Self>,
        agent: &str,
        project: &str,
        bot: Option<&str>,
    ) -> Result<Option<ComputerSession>, String> {
        if self.stopped.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let _guard = self.fs_lock.lock().unwrap_or_else(|e| e.into_inner());
        let url = {
            let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(port) = g.port.filter(|_| g.enabled) else {
                return Ok(None);
            };
            format!("http://127.0.0.1:{port}{MCP_PATH}")
        };
        let slug = format!("computer-{:032x}", rand::random::<u128>());
        let token = generate_token();
        let mut env = vec![
            ("DESK_MCP_URL", url.clone()),
            ("DESK_MCP_TOKEN", token.clone()),
            ("DESK_MCP_AUTH", format!("Bearer {token}")),
        ];
        let mut args = Vec::new();
        let mut config_path = None;
        match agent {
            "claude" => {
                let path = sessions_dir(&self.support_dir).join(format!("{slug}.json"));
                let original = claude_mcp_json(&url);
                write_json(
                    &path,
                    &json!({"mcpServers": {&slug: original["mcpServers"][SERVER_NAME]}}),
                )?;
                config_path = Some(path);
            }
            "codex" => {
                args.extend(["--config".into(), format!("mcp_servers.{slug}={{ url = {}, bearer_token_env_var = \"DESK_MCP_TOKEN\" }}", json!(url))]);
            }
            "gemini" if can_use_gemini_defaults() => {
                let config = gemini_tile_settings(Some(&url), &[])?;
                let path = sessions_dir(&self.support_dir).join(format!("{slug}.json"));
                write_json(
                    &path,
                    &json!({"mcpServers": {&slug: config["mcpServers"][SERVER_NAME]}}),
                )?;
                env.push((GEMINI_DEFAULTS, path.display().to_string()));
                config_path = Some(path);
            }
            // It also reads tool servers from a folder that is added to one run, so its own settings stay as they are.
            // It fills in no variables there: the token is in this private file, which goes away with the run.
            "agy" => {
                let dir = sessions_dir(&self.support_dir).join(&slug);
                let path = dir.join(AGY_CONFIG);
                write_json(
                    &path,
                    &json!({"mcpServers": {AGY_SERVER: {
                        "serverUrl": url,
                        "timeoutSeconds": CLIENT_TIMEOUT_SECS,
                        "headers": {"Authorization": format!("Bearer {token}")},
                    }}}),
                )?;
                args.extend(["--add-dir".into(), dir.to_string_lossy().into_owned()]);
                config_path = Some(path);
            }
            _ => return Ok(None),
        }
        let claude_config = (agent == "claude").then(|| config_path.clone()).flatten();
        self.activate_session(ActiveSession {
            // Whether a step is allowed was already decided by the CLI and its permission mode.
            chat: bot.map(|id| ChatIdentity { id: format!("bot:{id}"), permission: crate::chat::Permission::Yolo }),
            slug: slug.clone(),
            agent: agent.into(),
            project_path: project.into(),
            token,
            config_path,
            registered_ms: now_ms(),
            computer_only: true,
            nesting_depth: 0,
            web_identity: generate_token(),
        });
        Ok(Some(ComputerSession {
            registration: SessionRegistration {
                env,
                claude_config,
                args,
            },
            engine: Arc::downgrade(self),
            slug,
        }))
    }
}
