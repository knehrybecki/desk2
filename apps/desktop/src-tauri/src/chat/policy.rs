//! Fail closed when an ACP provider cannot confirm Desk's interactive policy.
//! This is an application permission boundary, not an operating-system sandbox.
use super::{Agent, Config, Permission, is_agy};
use serde_json::{Value, json};

const OPENCODE_ASK: &str = "desk-ask";

pub(super) fn opencode_command<'a>(cmd: &'a mut std::process::Command, support: &std::path::Path) -> &'a mut std::process::Command {
    // OpenCode 2 adds Code Mode (`execute`), background automations and cross-session/worktree/API
    // helpers that either hide inner calls from ACP or run without `permission.assert`. Denying
    // `execute` makes OpenCode 2 expose tools directly so every step reaches Desk and the brake
    // (in 2.7.0+ standalone `webfetch` moved into `execute`; regular OpenCode chats stay
    // `only_artifacts` in `mcp.rs`, so web fetches go through braked shell commands like `curl`
    // or a user-configured MCP server). `opencode_api` is denied so `opencode://` cannot steer sessions.
    let mut rules = json!({
        "*": "ask",
        "task": "deny",
        "execute": "deny",
        "automation_*": "deny",
        "opencode_session_*": "deny",
        "opencode_api": "deny",
        "opencode_worktree_create": "deny",
        "cd": "deny"
    });
    if let Some(skills) = crate::accounts::skills_hub::opencode_skill_rules(support) {
        rules["skill"] = Value::Object(skills);
    }
    // The shared MCP file is loaded by the ACP client. Loading it in OpenCode
    // too would give unchecked servers a second route into this chat.
    cmd.arg("acp")
        .env_remove("OPENCODE_CONFIG")
        .env_remove("OPENCODE_CONFIG_DIR")
        .env_remove("OPENCODE_PERMISSION")
        .env_remove("OPENCODE_FLAGS")
        .env_remove("OPENCODE_CONFIG_PROJECT_DISABLE")
        .env("OPENCODE_DISABLE_PROJECT_CONFIG", "true")
        .env("OPENCODE_CONFIG_CONTENT", json!({
            "default_agent": OPENCODE_ASK,
            "agent": {OPENCODE_ASK: {"mode":"primary","permission":rules}},
            // OpenCode 2.4.4+ stores "Allow always" approvals in SQLite across sessions;
            // disable saving and replaying them so no step can bypass Desk unasked.
            "policies": [
                {"action": "experimental.permission.save", "resource": "*", "effect": "deny"},
                {"action": "experimental.tool.auto", "resource": "*", "effect": "deny"}
            ],
            // Without this a refused step in v1 ends the whole answer, and the rest of the task is not done.
            "experimental": {"continue_loop_on_deny": true}
        }).to_string())
}

/// Whether the safety brake stands before every step: only these agents ask Desk about each of them.
pub(super) fn braked(cfg: &Config) -> bool {
    matches!(cfg.agent, Agent::Codex | Agent::Opencode) || is_vibe(cfg)
}

fn is_vibe(cfg: &Config) -> bool {
    cfg.acp.as_ref().is_some_and(|acp| acp.id == "mistral-vibe")
}

/// Commands Vibe runs without a question: none, and no reader belongs here, not even `echo` or `cat`.
/// Vibe looks at how a command begins, and 2.25.0 to 2.25.3 let `echo x > file` through that way. Up to 3.1 it also
/// passes `rg --pre`, which runs a program. Desk starts any version with an "ask" mode, so each command has to ask.
const VIBE_UNASKED: &str = "[]";

pub(super) fn acp_command<'a>(cmd: &'a mut std::process::Command, cfg: &Config) -> &'a mut std::process::Command {
    cmd.args(cfg.acp.iter().flat_map(|a| a.args.iter()));
    if is_vibe(cfg) {
        // For this start only, whatever its settings allow: a command nobody asks about would pass the safety brake.
        cmd.env("VIBE_TOOLS__BASH__PERMISSION", "ask").env("VIBE_TOOLS__BASH__ALLOWLIST", VIBE_UNASKED);
    }
    cmd
}

pub(super) fn check_opencode(init: &Value) -> Result<(), String> {
    // Refuse an unrecognized implementation or a version whose interactive
    // ask policy cannot guarantee every step asks Desk before opening a session.
    if init["agentInfo"]["name"] != "OpenCode" {
        return Err(unavailable());
    }
    let Some(raw) = init["agentInfo"]["version"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Err(unavailable());
    };
    if opencode_version_supported(raw) {
        return Ok(());
    }
    match parse_opencode_version(raw) {
        Some(v) if v.major > 2 => Err(format!(
            "OpenCode {raw}: {}",
            tr!(
                "ta nowsza wersja nie jest jeszcze obsługiwana w czacie Deska (nie można potwierdzić trybu pytania o zgodę). Zaktualizuj Deska albo użyj terminala.",
                "this newer version is not supported in Desk chat yet (the ask-for-permission mode cannot be confirmed). Update Desk or use the terminal."
            )
        )),
        Some(_) => Err(format!(
            "OpenCode {raw}: {}",
            tr!(
                "nie można potwierdzić trybu pytania o zgodę (wymagany co najmniej 2.4.4 albo 1.19.3). Czat nie został uruchomiony. Zaktualizuj OpenCode albo użyj terminala.",
                "the ask-for-permission mode could not be confirmed (at least 2.4.4 or 1.19.3 is required). Chat was not started. Update OpenCode or use the terminal."
            )
        )),
        None => Err(format!(
            "OpenCode {raw}: {}",
            tr!(
                "nieznana wersja agenta — nie można potwierdzić trybu pytania o zgodę. Zaktualizuj Deska lub OpenCode albo użyj terminala.",
                "unrecognized agent version — the ask-for-permission mode could not be confirmed. Update Desk or OpenCode, or use the terminal."
            )
        )),
    }
}

fn parse_opencode_version(version: &str) -> Option<crate::update::SemVer> {
    let trimmed = version.trim();
    let token = trimmed
        .strip_prefix("opencode ")
        .or_else(|| trimmed.strip_prefix("OpenCode "))
        .unwrap_or(trimmed)
        .trim();
    crate::update::parse_version(token)
}

pub(crate) fn opencode_version_supported(version: &str) -> bool {
    // In 2.x, `experimental.permission.save` and `experimental.tool.auto` arrived in 2.4.4;
    // earlier 2.x releases replay saved SQLite approvals over `ask` rules without asking Desk.
    parse_opencode_version(version).is_some_and(|v| {
        !v.is_prerelease()
            && ((v.major == 1 && (v.minor, v.patch) >= (19, 3))
                || (v.major == 2 && (v.minor, v.patch) >= (4, 4)))
    })
}

pub(super) fn unavailable() -> String {
    tr!(
        "Nie można potwierdzić trybu pytania o zgodę. Czat nie został uruchomiony. Użyj terminala albo zaktualizuj agenta.",
        "The ask-for-permission mode could not be confirmed. Chat was not started. Use the terminal or update the agent."
    ).into()
}

#[derive(Clone, Copy)]
pub(super) enum AskPolicy {
    Config(&'static str),
    Mode,
    Opencode,
}

fn mode_option(result: &Value) -> Option<&Value> {
    result["configOptions"].as_array()?.iter()
        .find(|option| option["id"] == "mode" && option["type"] == "select")
}

fn desired_agy_mode(permission: Permission) -> &'static str {
    match permission {
        Permission::Ask => "default",
        Permission::Read => "plan",
        Permission::Edit => "accept-edits",
        Permission::Yolo => "auto",
    }
}

/// The permission modes the catalog gives for the ACP agent of this chat.
pub(super) fn acp_modes(cfg: &Config) -> Option<crate::agent_catalog::AcpModes> {
    crate::agent_catalog::acp_modes(&cfg.acp.as_ref()?.id)
}

/// The mode a generic ACP agent must confirm. Only an agent whose modes are in
/// the catalog has one for more than Ask, and there is none for Read.
fn desired_acp_mode(cfg: &Config) -> Option<&'static str> {
    match (cfg.permission, acp_modes(cfg)) {
        (Permission::Ask, None) => Some("default"),
        (Permission::Ask, Some(modes)) => Some(modes.ask),
        (Permission::Edit, Some(modes)) => Some(modes.edits),
        (Permission::Yolo, Some(modes)) => Some(modes.yolo),
        _ => None,
    }
}

impl AskPolicy {
    pub fn from_open(cfg: &Config, result: &Value) -> Result<Self, String> {
        if cfg.agent == Agent::Opencode {
            let policy = Self::Opencode;
            policy.confirm(result)?;
            return Ok(policy);
        }
        let agy = cfg.agent == Agent::Gemini && is_agy(&cfg.program);
        // Antigravity and a generic ACP agent offer permission modes as a "mode" config option;
        // a generic one may instead advertise session modes. Anything else fails closed.
        if agy || cfg.agent == Agent::Acp {
            if let Some(option) = mode_option(result) {
                let want = if agy { desired_agy_mode(cfg.permission) } else { desired_acp_mode(cfg).ok_or_else(unavailable)? };
                let options = option["options"].as_array();
                let offers = |v: &str| options.is_some_and(|list| list.iter().any(|o| o["value"] == v));
                if offers(want) {
                    return Ok(Self::Config(want));
                }
                if agy && want != "default" && offers("default") {
                    return Ok(Self::Config("default"));
                }
                return Err(unavailable());
            }
            // Session modes are only ever set to "default", which is Ask.
            return if agy || cfg.permission != Permission::Ask { Err(unavailable()) } else { Self::from_modes(result) };
        }
        // The legacy CLI is launched with --approval-mode default. Reapply the
        // advertised ACP default before each turn, including resumed sessions.
        if cfg.agent == Agent::Gemini {
            return Self::from_modes(result);
        }
        Err(unavailable())
    }

    fn from_modes(result: &Value) -> Result<Self, String> {
        result["modes"]["availableModes"].as_array()
            .is_some_and(|options| options.iter().any(|option| option["id"] == "default"))
            .then_some(Self::Mode)
            .ok_or_else(unavailable)
    }

    pub fn request(self, session: &str) -> (&'static str, Value) {
        match self {
            Self::Config(mode) => ("session/set_config_option",
                json!({"sessionId":session,"configId":"mode","value":mode})),
            Self::Mode => ("session/set_mode", json!({"sessionId":session,"modeId":"default"})),
            Self::Opencode => ("session/set_config_option",
                json!({"sessionId":session,"configId":"mode","value":OPENCODE_ASK})),
        }
    }

    pub fn confirm(self, result: &Value) -> Result<(), String> {
        match self {
            Self::Config(mode) if mode_option(result).is_none_or(|option| option["currentValue"] != mode) =>
                Err(unavailable()),
            Self::Opencode if mode_option(result).is_none_or(|option| option["currentValue"] != OPENCODE_ASK) =>
                Err(unavailable()),
            // SetSessionMode returns an empty result on success.
            _ => Ok(()),
        }
    }

    pub fn check_update(self, update: &Value) -> Result<(), String> {
        let expected = match self {
            Self::Opencode => OPENCODE_ASK,
            Self::Config(mode) => mode,
            Self::Mode => "default",
        };
        match update["sessionUpdate"].as_str() {
            Some("current_mode_update") if update["currentModeId"] != expected => Err(unavailable()),
            Some("config_option_update" | "config_options_update") if mode_option(update)
                .is_some_and(|option| option["currentValue"] != expected) => Err(unavailable()),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_skill_turned_off_for_opencode_is_off_in_its_chats_too() {
        let support = tempfile::tempdir().unwrap();
        let config = || {
            let mut cmd = crate::background::command("opencode");
            cmd.env("OPENCODE_FLAGS", "all")
                .env("OPENCODE_CONFIG_PROJECT_DISABLE", "0");
            opencode_command(&mut cmd, support.path());
            for cleared in ["OPENCODE_FLAGS", "OPENCODE_CONFIG_PROJECT_DISABLE"] {
                assert_eq!(
                    cmd.get_envs().find(|(k, _)| *k == cleared).and_then(|(_, v)| v),
                    None,
                    "{cleared} must be stripped"
                );
            }
            let text = cmd.get_envs().find(|(k, _)| *k == "OPENCODE_CONFIG_CONTENT").unwrap().1.unwrap().to_str().unwrap().to_owned();
            serde_json::from_str::<Value>(&text).unwrap()
        };
        let base_rules = json!({
            "*": "ask",
            "task": "deny",
            "execute": "deny",
            "automation_*": "deny",
            "opencode_session_*": "deny",
            "opencode_api": "deny",
            "opencode_worktree_create": "deny",
            "cd": "deny"
        });
        let cfg = config();
        assert_eq!(cfg["agent"][OPENCODE_ASK]["permission"], base_rules);
        assert_eq!(
            cfg["policies"],
            json!([
                {"action": "experimental.permission.save", "resource": "*", "effect": "deny"},
                {"action": "experimental.tool.auto", "resource": "*", "effect": "deny"}
            ])
        );
        std::fs::create_dir_all(support.path().join("opencode")).unwrap();
        std::fs::write(support.path().join("opencode/opencode.json"), r#"{"permission":{"skill":{"one":"deny","two":"allow"}}}"#).unwrap();
        let mut with_skill = base_rules;
        with_skill["skill"] = json!({"one": "deny"});
        assert_eq!(config()["agent"][OPENCODE_ASK]["permission"], with_skill);
    }
    #[test]
    fn vibe_asks_about_every_command_in_every_mode() {
        for permission in [Permission::Ask, Permission::Read, Permission::Edit, Permission::Yolo] {
            let cfg = Config {
                computer: None, agent: Agent::Acp, program: "vibe-acp".into(), cwd: ".".into(),
                model: None, effort: None, permission, env: vec![], disabled_mcp: vec![], mcp: Default::default(),
                acp: Some(super::super::generic::AcpAgent { id: "mistral-vibe".into(), args: vec![] }),
            };
            let mut cmd = crate::background::command("vibe-acp");
            acp_command(&mut cmd, &cfg);
            let env = |name: &str| cmd.get_envs().find(|(key, _)| *key == name)
                .and_then(|(_, value)| value?.to_str()).unwrap_or_default().to_string();
            assert_eq!(env("VIBE_TOOLS__BASH__PERMISSION"), "ask", "{permission:?}");
            let unasked: Vec<String> = serde_json::from_str(&env("VIBE_TOOLS__BASH__ALLOWLIST")).unwrap();
            assert!(unasked.is_empty(), "{permission:?}: Vibe would run these without a question: {unasked:?}");
        }
    }
    #[test]
    fn opencode_must_advertise_the_configured_ask_agent() {
        for supported in ["1.19.3", "1.19.6", "2.4.4", "2.6.7", "2.7.0", "opencode v2.6.7"] {
            assert!(opencode_version_supported(supported), "{supported}");
        }
        for rejected in ["1.19.2", "2.0.0", "2.4.3", "2.6.7-beta.1", "3.0.0", "opencode v3.0.0"] {
            assert!(!opencode_version_supported(rejected), "{rejected}");
        }
        assert!(check_opencode(&json!({"agentInfo":{"name":"OpenCode","version":"1.19.3"}})).is_ok());
        assert!(check_opencode(&json!({"agentInfo":{"name":"OpenCode","version":"2.4.4"}})).is_ok());
        assert!(check_opencode(&json!({"agentInfo":{"name":"OpenCode","version":"2.6.7"}})).is_ok());

        // Earlier 2.x releases without saved-approval blocking are refused and ask to update OpenCode.
        let too_old = check_opencode(&json!({"agentInfo":{"name":"OpenCode","version":"2.0.0"}})).unwrap_err();
        assert!(too_old.contains("2.0.0") && too_old.contains("2.4.4"), "{too_old}");

        // Unknown newer major versions name the version and point to updating Desk or using the terminal.
        let newer = check_opencode(&json!({"agentInfo":{"name":"OpenCode","version":"3.0.0"}})).unwrap_err();
        assert!(newer.contains("3.0.0") && newer.contains("Desk"), "{newer}");
        let odd = check_opencode(&json!({"agentInfo":{"name":"OpenCode","version":"next-2027"}})).unwrap_err();
        assert!(odd.contains("next-2027"), "{odd}");

        let ask = AskPolicy::Opencode;
        assert!(ask.confirm(&json!({"configOptions":[
            {"id":"mode","type":"select","currentValue":"desk-ask"}
        ]})).is_ok());
        assert!(ask.confirm(&json!({"configOptions":[
            {"id":"mode","type":"select","currentValue":"build"}
        ]})).is_err());
        assert!(ask.check_update(&json!({"sessionUpdate":"current_mode_update","currentModeId":"build"})).is_err());
        // OpenCode 2.x ACP emits `config_option_update` (singular).
        assert!(ask.check_update(&json!({
            "sessionUpdate":"config_option_update",
            "configOptions":[{"id":"mode","type":"select","currentValue":"build"}]
        })).is_err());
        assert!(ask.check_update(&json!({
            "sessionUpdate":"config_option_update",
            "configOptions":[{"id":"mode","type":"select","currentValue":"desk-ask"}]
        })).is_ok());
    }
    #[test]
    fn ask_policy_confirms_the_actual_value_and_rejects_later_downgrades() {
        let confirmed = json!({"configOptions":[{"id":"mode","type":"select","currentValue":"default"}]});
        assert!(AskPolicy::Config("default").confirm(&confirmed).is_ok());
        assert!(AskPolicy::Config("default").confirm(&json!({})).is_err());
        assert!(AskPolicy::Config("default").confirm(&json!({"configOptions":[
            {"id":"mode","type":"select","currentValue":"auto"}
        ]})).is_err());
        assert!(AskPolicy::Config("default").check_update(&json!({
            "sessionUpdate":"current_mode_update","currentModeId":"auto"
        })).is_err());
        assert!(AskPolicy::Config("default").check_update(&json!({
            "sessionUpdate":"config_options_update","configOptions":[
                {"id":"mode","type":"select","currentValue":"auto"}
            ]
        })).is_err());
        assert!(AskPolicy::Config("default").check_update(&json!({
            "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hello"}
        })).is_ok());
        assert!(AskPolicy::Config("auto").confirm(&json!({"configOptions":[
            {"id":"mode","type":"select","currentValue":"auto"}
        ]})).is_ok());
    }
}
