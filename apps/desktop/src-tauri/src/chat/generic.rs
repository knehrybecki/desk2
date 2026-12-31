//! Chats with any ACP agent of the catalog (or a custom agent marked ACP):
//! one chat agent kind that carries the agent's id; the program and its ACP
//! arguments are resolved from `agent_catalog` when the chat starts. The wire
//! protocol is the shared ACP client in `rpc.rs`, in ask mode only.

use crate::agent_catalog as catalog;
use crate::agents::CustomAgent;
use std::path::PathBuf;

/// Which ACP agent a chat runs and how it is started.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AcpAgent {
    pub id: String,
    pub args: Vec<String>,
}

/// The four chat backends have their own launch code; everything else goes here.
const BUILTIN: [&str; 4] = ["claude", "codex", "gemini", "opencode"];

/// Program and arguments for `id`, or why it cannot chat over ACP. `absent`: what to say about an agent (its id and
/// its program) that is not installed.
pub fn resolve(
    id: &str,
    custom: &[CustomAgent],
    which: impl Fn(&str) -> Option<PathBuf>,
    absent: impl Fn(&str, &str) -> String,
) -> Result<(PathBuf, AcpAgent), String> {
    let missing = || absent(id, id);
    if BUILTIN.contains(&id) {
        return Err(format!("{id} has its own chat"));
    }
    if let Some(entry) = catalog::get(id) {
        let (program, args) = entry.acp_command("").ok_or_else(|| not_acp(id))?;
        let program = if program.is_empty() {
            entry.names().find_map(&which).ok_or_else(missing)?
        } else {
            which(&program).ok_or_else(missing)?
        };
        return Ok((program, AcpAgent { id: id.into(), args }));
    }
    let agent = custom.iter().find(|c| c.id == id && c.acp).ok_or_else(|| not_acp(id))?;
    let mut words = agent.command.split_whitespace();
    let program = words.next().ok_or_else(missing)?;
    let program = which(program).ok_or_else(|| absent(id, program))?;
    Ok((program, AcpAgent { id: id.into(), args: words.map(str::to_string).collect() }))
}

fn not_acp(id: &str) -> String {
    format!("{id} does not speak ACP, so it has no chat. Use its terminal.")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resolve(id: &str, custom: &[CustomAgent], which: impl Fn(&str) -> Option<PathBuf>) -> Result<(PathBuf, AcpAgent), String> {
        super::resolve(id, custom, which, |id, program| format!("{id} ({program}) not found"))
    }

    fn found(names: &'static [&'static str]) -> impl Fn(&str) -> Option<PathBuf> {
        move |p| names.contains(&p).then(|| PathBuf::from(format!("/bin/{p}")))
    }

    #[test]
    fn a_catalog_agent_resolves_its_program_and_acp_arguments() {
        let (program, acp) = resolve("goose", &[], found(&["goose"])).unwrap();
        assert_eq!(program, PathBuf::from("/bin/goose"));
        assert_eq!(acp, AcpAgent { id: "goose".into(), args: vec!["acp".into()] });
        // Its own program name, not the terminal one.
        let (program, acp) = resolve("dsh", &[], found(&["dsh"])).unwrap();
        assert_eq!((program, acp.args), (PathBuf::from("/bin/dsh"), vec!["--profile".to_string(), "acp".into()]));
        // An alias counts as installed.
        assert!(resolve("kimi", &[], found(&["kimi-code"])).is_ok());
    }

    #[test]
    fn a_missing_or_non_acp_agent_has_no_chat() {
        assert!(resolve("goose", &[], found(&[])).unwrap_err().contains("not found"));
        assert!(resolve("aider", &[], found(&["aider"])).unwrap_err().contains("ACP"));
        assert!(resolve("claude", &[], found(&["claude"])).unwrap_err().contains("own chat"));
        assert!(resolve("nope", &[], found(&[])).is_err());
    }

    #[test]
    fn a_custom_agent_chats_only_when_marked_acp() {
        let custom = |acp| vec![CustomAgent { id: "mine".into(), command: "mine --serve acp".into(), acp }];
        let (program, acp) = resolve("mine", &custom(true), found(&["mine"])).unwrap();
        assert_eq!(program, PathBuf::from("/bin/mine"));
        assert_eq!(acp.args, ["--serve", "acp"]);
        assert!(resolve("mine", &custom(false), found(&["mine"])).is_err());
        let own = [CustomAgent { id: "mine".into(), command: "my-tool acp".into(), acp: true }];
        assert_eq!(resolve("mine", &own, found(&[])).unwrap_err(), "mine (my-tool) not found");
    }
}
