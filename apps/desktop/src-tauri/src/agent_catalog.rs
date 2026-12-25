//! The catalog of coding-agent CLIs Desk knows: how to find each one, how to
//! install it, how it speaks (ACP or terminal only) and which launch flags
//! give it Desk's permission setting. Data first: one row per agent, no code
//! per agent. The four chat backends (`chat::Agent`) are unaffected.
//!
//! Install commands are only those confirmed in the reference table or the
//! agent's own docs; where none is known, `home` is shown instead.
//!
//! The table and the flag mappings follow the MIT-licensed catalog listed in
//! THIRD_PARTY_NOTICES.md.

/// How an agent speaks ACP over stdio: the program (None = the detected one)
/// and its arguments.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Acp {
    pub program: Option<&'static str>,
    pub args: &'static [&'static str],
    /// How the agent names its permission modes. None: it is only asked for its
    /// "default" mode, so its chat never gets more than Ask.
    pub modes: Option<AcpModes>,
}

/// Values of the agent's own "mode" option for Desk's permission setting.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AcpModes {
    pub ask: &'static str,
    pub edits: &'static str,
    pub yolo: &'static str,
}

#[derive(Clone, Copy, Debug)]
pub struct Entry {
    pub id: &'static str,
    pub name: &'static str,
    /// Program that proves the CLI is installed (first word of the launch command).
    pub cmd: &'static str,
    /// Other names the same CLI installs under.
    pub aliases: &'static [&'static str],
    /// Command a terminal session runs; empty = `cmd`.
    pub launch: &'static str,
    /// Install command, POSIX sh / PowerShell; empty = none known for that shell.
    pub install_sh: &'static str,
    pub install_ps: &'static str,
    /// Where to read how to install it when there is no command.
    pub home: &'static str,
    pub acp: Option<Acp>,
    /// Launch flags per permission mode; empty = the agent has no such mode.
    pub ask: &'static str,
    pub edits: &'static str,
    pub auto: &'static str,
    pub yolo: &'static str,
    /// Environment that gives full access (an agent whose bypass is a variable).
    pub yolo_env: &'static [(&'static str, &'static str)],
}

const NONE: Entry = Entry {
    id: "", name: "", cmd: "", aliases: &[], launch: "", install_sh: "", install_ps: "",
    home: "", acp: None, ask: "", edits: "", auto: "", yolo: "", yolo_env: &[],
};

const fn acp(args: &'static [&'static str]) -> Option<Acp> {
    Some(Acp { program: None, args, modes: None })
}

/// Order matters: the first rows are the long-standing built-ins, then the rest.
pub const CATALOG: &[Entry] = &[
    Entry { id: "claude", name: "Claude Code", cmd: "claude",
        install_sh: "curl -fsSL https://claude.ai/install.sh | bash", install_ps: "irm https://claude.ai/install.ps1 | iex",
        home: "claude.ai", ask: "--permission-mode default", edits: "--permission-mode acceptEdits",
        auto: "--permission-mode auto", yolo: "--dangerously-skip-permissions", ..NONE },
    Entry { id: "codex", name: "Codex", cmd: "codex",
        install_sh: "npm install -g @openai/codex", install_ps: "npm install -g @openai/codex", home: "openai.com",
        ask: "-a on-request -s read-only -c approvals_reviewer=user", auto: "--approve-for-me",
        yolo: "--dangerously-bypass-approvals-and-sandbox", ..NONE },
    Entry { id: "opencode", name: "OpenCode", cmd: "opencode",
        install_sh: "curl -fsSL https://opencode.ai/install | bash", install_ps: "npm install -g opencode-ai",
        home: "opencode.ai", acp: acp(&["acp"]), ..NONE },
    Entry { id: "gemini", name: "Gemini", cmd: "gemini",
        install_sh: "npm install -g @google/gemini-cli", install_ps: "npm install -g @google/gemini-cli",
        home: "gemini.google.com", acp: acp(&["--acp"]), yolo: "--yolo", ..NONE },
    Entry { id: "aider", name: "Aider", cmd: "aider",
        install_sh: "curl -LsSf https://aider.chat/install.sh | sh", install_ps: "irm https://aider.chat/install.ps1 | iex",
        home: "aider.chat", yolo: "--yes-always", ..NONE },
    Entry { id: "cursor", name: "Cursor", cmd: "cursor-agent",
        install_sh: "curl -fsSL https://cursor.com/install | bash", install_ps: "irm 'https://cursor.com/install?win32=true' | iex",
        home: "cursor.com", acp: acp(&["--disable-auto-update", "acp"]), auto: "--auto-review", yolo: "--yolo", ..NONE },
    Entry { id: "antigravity", name: "Antigravity", cmd: "agy",
        install_sh: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        install_ps: "irm https://antigravity.google/cli/install.ps1 | iex",
        home: "antigravity.google", acp: acp(&["acp"]), auto: "--mode auto", yolo: "--dangerously-skip-permissions", ..NONE },
    Entry { id: "opencode2", name: "OpenCode 2", cmd: "opencode2", launch: "opencode2 --standalone",
        home: "opencode.ai", acp: acp(&["acp"]), ..NONE },
    Entry { id: "amp", name: "Amp", cmd: "amp", home: "ampcode.com", yolo: "--dangerously-allow-all", ..NONE },
    Entry { id: "cline", name: "Cline", cmd: "cline", install_sh: "npm install -g cline", install_ps: "npm install -g cline",
        home: "cline.bot", acp: acp(&["--acp"]), yolo: "--auto-approve true", ..NONE },
    Entry { id: "copilot", name: "GitHub Copilot", cmd: "copilot",
        install_sh: "curl -fsSL https://gh.io/copilot-install | bash", home: "github.com/features/copilot",
        acp: acp(&["--acp"]), yolo: "--yolo", ..NONE },
    Entry { id: "devin", name: "Devin", cmd: "devin", install_sh: "curl -fsSL https://cli.devin.ai/install.sh | bash",
        install_ps: "irm https://cli.devin.ai/install.ps1 | iex", home: "devin.ai",
        acp: acp(&["acp", "--process-model", "in-process"]),
        yolo: "--permission-mode bypass --respect-workspace-trust false", ..NONE },
    Entry { id: "droid", name: "Droid", cmd: "droid", install_sh: "curl -fsSL https://app.factory.ai/cli | sh",
        home: "factory.ai", acp: acp(&["exec", "--output-format", "acp"]), yolo: "--auto high", ..NONE },
    Entry { id: "goose", name: "Goose", cmd: "goose",
        install_sh: "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash",
        install_ps: "irm https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1 | iex",
        home: "goose-docs.ai", acp: acp(&["acp"]), yolo_env: &[("GOOSE_MODE", "auto")], ..NONE },
    Entry { id: "grok", name: "Grok", cmd: "grok", home: "x.ai", acp: acp(&["agent", "stdio"]),
        ask: "--permission-mode default", yolo: "--permission-mode bypassPermissions", ..NONE },
    Entry { id: "kimi", name: "Kimi", cmd: "kimi", aliases: &["kimi-code"],
        install_sh: "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash", home: "moonshot.cn",
        acp: acp(&["acp"]), yolo: "--auto", ..NONE },
    Entry { id: "kiro", name: "Kiro", cmd: "kiro-cli", launch: "kiro-cli chat --tui",
        install_sh: "curl -fsSL https://cli.kiro.dev/install | bash", home: "kiro.dev",
        acp: acp(&["acp", "--agent-engine", "v3", "--auth-method", "cli"]), yolo: "--trust-all-tools", ..NONE },
    Entry { id: "mistral-vibe", name: "Mistral Vibe", cmd: "vibe", aliases: &["mistral-vibe"], home: "mistral.ai",
        acp: Some(Acp { program: Some("vibe-acp"), args: &[],
            // With full rights Vibe asks too, and Desk answers yes at once: the safety brake sees each step that way.
            modes: Some(AcpModes { ask: "ask", edits: "accept-edits", yolo: "ask" }) }),
        yolo: "--agent auto-approve", ..NONE },
    Entry { id: "qwen-code", name: "Qwen Code", cmd: "qwen",
        install_sh: "curl -fsSL https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.sh | bash",
        install_ps: "irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1 | iex",
        home: "qwenlm.github.io", acp: acp(&["--acp"]), yolo: "--approval-mode yolo", ..NONE },
    Entry { id: "crush", name: "Charm Crush", cmd: "crush", home: "charm.sh", yolo: "--yolo", ..NONE },
    Entry { id: "continue", name: "Continue", cmd: "cn", home: "continue.dev", yolo: "--allow \"*\"", ..NONE },
    Entry { id: "aug", name: "Auggie", cmd: "auggie", install_sh: "npm install -g @augmentcode/auggie",
        install_ps: "npm install -g @augmentcode/auggie", home: "augmentcode.com", acp: acp(&["--acp"]), ..NONE },
    Entry { id: "codebuff", name: "Codebuff", cmd: "codebuff", home: "codebuff.com", ..NONE },
    Entry { id: "freebuff", name: "Freebuff", cmd: "freebuff", home: "freebuff.com", ..NONE },
    Entry { id: "pi", name: "Pi", cmd: "pi", home: "pi.dev", ..NONE },
    Entry { id: "omp", name: "OMP", cmd: "omp", home: "omp.sh", acp: acp(&["acp"]), ..NONE },
    Entry { id: "hermes", name: "Hermes", cmd: "hermes", launch: "hermes --tui",
        install_sh: "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash", home: "nousresearch.com",
        acp: acp(&["acp"]), yolo: "--yolo", ..NONE },
    Entry { id: "trae", name: "Trae", cmd: "traecli", home: "trae.cn", yolo: "--yolo", ..NONE },
    Entry { id: "qoder", name: "Qoder CLI", cmd: "qodercli", aliases: &["qoder"], home: "qoder.com",
        yolo: "--dangerously-skip-permissions", ..NONE },
    Entry { id: "qoder-cn", name: "Qoder CLI China", cmd: "qoderclicn", aliases: &["qodercn"],
        install_sh: "curl -fsSL https://qoder.com.cn/install | bash", install_ps: "irm https://qoder.com.cn/install.ps1 | iex",
        home: "qoder.cn", acp: acp(&["--acp"]), yolo: "--dangerously-skip-permissions", ..NONE },
    Entry { id: "kilo", name: "Kilocode", cmd: "kilo", install_sh: "curl -fsSL https://kilo.ai/cli/install | bash",
        home: "kilo.ai", acp: acp(&["acp"]), ..NONE },
    Entry { id: "codebuddy", name: "CodeBuddy", cmd: "codebuddy", aliases: &["cbc"],
        install_sh: "npm install -g @tencent-ai/codebuddy-code", install_ps: "npm install -g @tencent-ai/codebuddy-code",
        home: "codebuddy.ai", acp: acp(&["--acp"]), yolo: "--dangerously-skip-permissions", ..NONE },
    Entry { id: "openclaude", name: "OpenClaude", cmd: "openclaude", home: "github.com",
        yolo: "--dangerously-skip-permissions", ..NONE },
    Entry { id: "autohand", name: "Autohand Code", cmd: "autohand", home: "autohand.ai", yolo: "--unrestricted", ..NONE },
    Entry { id: "ante", name: "Ante", cmd: "ante", home: "antigma.ai", yolo: "--yolo", ..NONE },
    Entry { id: "mimo-code", name: "MiMo Code", cmd: "mimo", install_sh: "curl -fsSL https://mimo.xiaomi.com/install | bash",
        install_ps: "irm https://mimo.xiaomi.com/install.ps1 | iex", home: "mimo.xiaomi.com", acp: acp(&["acp"]), ..NONE },
    Entry { id: "minimax-code", name: "MiniMax Code", cmd: "mcode", home: "agent.minimax.io", ..NONE },
    Entry { id: "command-code", name: "Command Code", cmd: "command-code", launch: "command-code --trust",
        home: "commandcode.ai", yolo: "--yolo", ..NONE },
    Entry { id: "rovo", name: "Rovo Dev", cmd: "acli", launch: "acli rovodev run", home: "atlassian.com", yolo: "--yolo", ..NONE },
    Entry { id: "openclaw", name: "OpenClaw", cmd: "openclaw", home: "openclaw.ai", ..NONE },
    Entry { id: "muse", name: "Muse", cmd: "muse", launch: "muse --trust-workspace", home: "dev.meta.ai", yolo: "--yolo", ..NONE },
    Entry { id: "zcode", name: "ZCode", cmd: "zcode", home: "zcode.z.ai", yolo: "--mode yolo", ..NONE },
    Entry { id: "prime-agent", name: "Prime Agent", cmd: "prime-agent", home: "primeintellect.ai", ..NONE },
    Entry { id: "dsh", name: "DeepSeek Harness", cmd: "dsh-tui", aliases: &["dst"], launch: "dsh-tui .",
        install_sh: "npm install -g @deepseek-ai/dsh", install_ps: "npm install -g @deepseek-ai/dsh", home: "deepseek.com",
        acp: Some(Acp { program: Some("dsh"), args: &["--profile", "acp"], modes: None }),
        yolo_env: &[("DSH_PERMISSION_MODE", "danger-full-access")], ..NONE },
    Entry { id: "reasonix", name: "Reasonix", cmd: "reasonix", home: "reasonix.homes", ..NONE },
    Entry { id: "jcode", name: "Jcode", cmd: "jcode", home: "jcode.sh", ..NONE },
];

pub fn get(id: &str) -> Option<&'static Entry> {
    CATALOG.iter().find(|e| e.id == id)
}

/// The permission modes `id` declares for its ACP chat. Such an agent is a full
/// choice in the model picker; the others chat in ask mode only.
pub fn acp_modes(id: &str) -> Option<AcpModes> {
    get(id)?.acp?.modes
}

/// Desk's permission setting for terminal sessions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Permission {
    /// Add nothing: the agent runs with its own configuration.
    Own,
    Ask,
    Edits,
    Auto,
    Yolo,
}

impl Permission {
    /// Anything unknown is the agent's own behaviour (nothing added), never more access.
    pub fn parse(value: &str) -> Self {
        match value {
            "ask" => Self::Ask,
            "edits" => Self::Edits,
            "auto" => Self::Auto,
            "yolo" => Self::Yolo,
            _ => Self::Own,
        }
    }
}

impl Entry {
    pub fn launch_command(&self) -> &'static str {
        if self.launch.is_empty() { self.cmd } else { self.launch }
    }

    /// Names the CLI may be installed under, main one first.
    pub fn names(&self) -> impl Iterator<Item = &'static str> {
        std::iter::once(self.cmd).chain(self.aliases.iter().copied())
    }

    /// Install command for this platform, None when there is none.
    pub fn installer(&self, windows: bool) -> Option<&'static str> {
        let cmd = if windows { self.install_ps } else { self.install_sh };
        (!cmd.is_empty()).then_some(cmd)
    }

    /// Flags and environment for `permission`. A mode the agent lacks falls back
    /// to the closest safer one (auto/edits -> ask), never to a wider one; an
    /// agent with no mapping at all gets nothing.
    pub fn permission(&self, permission: Permission) -> (&'static str, &'static [(&'static str, &'static str)]) {
        let pick = |flags: &'static str| (flags, &[][..]);
        match permission {
            Permission::Own => pick(""),
            Permission::Yolo if !self.yolo.is_empty() || !self.yolo_env.is_empty() => (self.yolo, self.yolo_env),
            Permission::Yolo | Permission::Auto | Permission::Edits | Permission::Ask => {
                let flags = match permission {
                    Permission::Auto if !self.auto.is_empty() => self.auto,
                    Permission::Edits if !self.edits.is_empty() => self.edits,
                    _ => self.ask,
                };
                pick(flags)
            }
        }
    }

    /// The program and arguments to run for a chat over ACP, when the agent speaks it.
    pub fn acp_command(&self, detected: &str) -> Option<(String, Vec<String>)> {
        let acp = self.acp?;
        let program = acp.program.map_or_else(|| detected.to_string(), str::to_string);
        Some((program, acp.args.iter().map(|a| a.to_string()).collect()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_unique_and_the_catalog_is_broad() {
        let mut ids: Vec<_> = CATALOG.iter().map(|e| e.id).collect();
        ids.sort();
        let before = ids.len();
        ids.dedup();
        assert_eq!(before, ids.len());
        assert!(before >= 45);
        for id in ["claude", "codex", "antigravity", "gemini", "opencode", "aider", "amp", "cline", "copilot", "cursor",
            "devin", "droid", "goose", "grok", "kimi", "kiro", "mistral-vibe", "qwen-code", "crush", "continue", "aug",
            "codebuff", "pi", "omp", "hermes", "trae", "qoder"] {
            assert!(get(id).is_some(), "{id}");
        }
        assert!(CATALOG.iter().all(|e| !e.name.is_empty() && !e.cmd.is_empty() && !e.home.is_empty()));
    }

    #[test]
    fn every_agent_can_be_installed_or_looked_up() {
        for e in CATALOG {
            let has_command = e.installer(false).is_some() || e.installer(true).is_some();
            assert!(has_command || !e.home.is_empty(), "{}", e.id);
        }
        assert_eq!(get("goose").unwrap().installer(true).unwrap().starts_with("irm "), true);
        assert!(get("grok").unwrap().installer(false).is_none());
    }

    #[test]
    fn launch_uses_the_catalog_command_and_aliases_are_probed() {
        assert_eq!(get("kiro").unwrap().launch_command(), "kiro-cli chat --tui");
        assert_eq!(get("aider").unwrap().launch_command(), "aider");
        assert_eq!(get("kimi").unwrap().names().collect::<Vec<_>>(), ["kimi", "kimi-code"]);
    }

    #[test]
    fn permission_flags_are_mapped_per_agent() {
        let claude = get("claude").unwrap();
        assert_eq!(claude.permission(Permission::Ask).0, "--permission-mode default");
        assert_eq!(claude.permission(Permission::Edits).0, "--permission-mode acceptEdits");
        assert_eq!(claude.permission(Permission::Auto).0, "--permission-mode auto");
        assert_eq!(claude.permission(Permission::Yolo).0, "--dangerously-skip-permissions");
        assert_eq!(claude.permission(Permission::Own).0, "");
        assert_eq!(get("codex").unwrap().permission(Permission::Auto).0, "--approve-for-me");
        let (flags, env) = get("goose").unwrap().permission(Permission::Yolo);
        assert_eq!((flags, env), ("", &[("GOOSE_MODE", "auto")][..]));
        assert_eq!(get("aider").unwrap().permission(Permission::Yolo).0, "--yes-always");
    }

    #[test]
    fn unknown_mappings_default_to_the_safest_mode() {
        // No auto/edits flag: falls back to ask, which for most agents is nothing at all.
        assert_eq!(get("gemini").unwrap().permission(Permission::Auto).0, "");
        assert_eq!(get("grok").unwrap().permission(Permission::Auto).0, "--permission-mode default");
        // An agent without any yolo mapping never gets wider access.
        let (flags, env) = get("opencode").unwrap().permission(Permission::Yolo);
        assert!(flags.is_empty() && env.is_empty());
        // Unknown setting text adds nothing.
        assert_eq!(Permission::parse("whatever"), Permission::Own);
        assert_eq!(Permission::parse(""), Permission::Own);
        assert_eq!(Permission::parse("yolo"), Permission::Yolo);
    }

    #[test]
    fn acp_agents_have_a_command() {
        let (program, args) = get("opencode").unwrap().acp_command("/bin/opencode").unwrap();
        assert_eq!((program.as_str(), args), ("/bin/opencode", vec!["acp".to_string()]));
        let (program, _) = get("dsh").unwrap().acp_command("dsh-tui").unwrap();
        assert_eq!(program, "dsh");
        let (program, args) = get("mistral-vibe").unwrap().acp_command("vibe").unwrap();
        assert_eq!((program.as_str(), args.len()), ("vibe-acp", 0));
        assert_eq!(acp_modes("mistral-vibe").unwrap().yolo, "ask", "the safety brake needs the questions");
        assert!(acp_modes("goose").is_none() && acp_modes("aider").is_none() && acp_modes("mine").is_none());
        assert!(get("aider").unwrap().acp_command("aider").is_none());
        assert!(CATALOG.iter().filter(|e| e.acp.is_some()).count() >= 18);
    }
}
