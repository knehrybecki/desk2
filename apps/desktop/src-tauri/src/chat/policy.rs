//! Fail closed when an ACP provider cannot confirm Desk's interactive policy.
//! This is an application permission boundary, not an operating-system sandbox.
use super::{Agent, Config, Permission, is_agy};
use serde_json::{Value, json};

const OPENCODE_ASK: &str = "desk-ask";

pub(super) fn opencode_command(cmd: &mut std::process::Command) -> &mut std::process::Command {
    // The shared MCP file is loaded by the ACP client. Loading it in OpenCode
    // too would give unchecked servers a second route into this chat.
    cmd.arg("acp")
        .env_remove("OPENCODE_CONFIG")
        .env_remove("OPENCODE_CONFIG_DIR")
        .env_remove("OPENCODE_PERMISSION")
        .env("OPENCODE_DISABLE_PROJECT_CONFIG", "true")
        .env("OPENCODE_CONFIG_CONTENT", json!({
            "default_agent": OPENCODE_ASK,
            "agent": {OPENCODE_ASK: {"mode":"primary","permission":{"*":"ask","task":"deny"}}},
            // Without this a refused step ends the whole answer, and the rest of the task is not done.
            "experimental": {"continue_loop_on_deny": true}
        }).to_string())
}

/// Whether the safety brake stands before every step: only these agents ask Desk about each of them.
pub(super) fn braked(cfg: &Config) -> bool {
    cfg.agent == Agent::Opencode || is_vibe(cfg)
}

fn is_vibe(cfg: &Config) -> bool {
    cfg.acp.as_ref().is_some_and(|acp| acp.id == "mistral-vibe")
}

/// Commands Vibe itself runs without a question. Its own list is longer, and a yes for ever in its terminal adds to it.
const VIBE_READS: &str = r#"["cat","date","diff","du","echo","file","git diff","git log","git status","grep","head","ls","pwd","rg","stat","tail","uname","wc","whoami"]"#;

pub(super) fn acp_command<'a>(cmd: &'a mut std::process::Command, cfg: &Config) -> &'a mut std::process::Command {
    cmd.args(cfg.acp.iter().flat_map(|a| a.args.iter()));
    if is_vibe(cfg) {
        // For this start only, whatever its settings allow: a command nobody asks about would pass the safety brake.
        let reads = if cfg.permission == Permission::Yolo { "[]" } else { VIBE_READS };
        cmd.env("VIBE_TOOLS__BASH__PERMISSION", "ask").env("VIBE_TOOLS__BASH__ALLOWLIST", reads);
    }
    cmd
}

pub(super) fn check_opencode(init: &Value) -> Result<(), String> {
    // This policy uses the v1 agent and permission schema. Refuse an
    // unrecognized implementation before opening a session or running a turn.
    if init["agentInfo"]["name"] != "OpenCode"
        || !init["agentInfo"]["version"].as_str().is_some_and(opencode_version_supported)
    {
        return Err(unavailable());
    }
    Ok(())
}

pub(crate) fn opencode_version_supported(version: &str) -> bool {
    crate::update::parse_version(version.trim())
        .is_some_and(|v| v.major == 1 && (v.minor, v.patch) >= (19, 3) && !v.is_prerelease())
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
            Some("config_options_update") if mode_option(update)
                .is_some_and(|option| option["currentValue"] != expected) => Err(unavailable()),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opencode_must_advertise_the_configured_ask_agent() {
        assert!(check_opencode(&json!({"agentInfo":{"name":"OpenCode","version":"1.19.3"}})).is_ok());
        assert!(check_opencode(&json!({"agentInfo":{"name":"OpenCode","version":"2.0.0"}})).is_err());
        let ask = AskPolicy::Opencode;
        assert!(ask.confirm(&json!({"configOptions":[
            {"id":"mode","type":"select","currentValue":"desk-ask"}
        ]})).is_ok());
        assert!(ask.confirm(&json!({"configOptions":[
            {"id":"mode","type":"select","currentValue":"build"}
        ]})).is_err());
        assert!(ask.check_update(&json!({"sessionUpdate":"current_mode_update","currentModeId":"build"})).is_err());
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
