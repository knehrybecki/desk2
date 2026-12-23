//! Per-invocation options only. An existing pane is never restarted or reconfigured.
use crate::tmux::shell_quote;

/// The TUI supplies the active thread in the pane title, including after /new
/// and /resume. Read only the id from the status JSON, never the prompt.
const AGY_TITLE: &str = r#"sed -nE 's/.*"conversation_id"[[:space:]]*:[[:space:]]*"([0-9a-fA-F-]{36})".*/\1/p'"#;

pub(crate) fn options(agent: &str, command: &str) -> Option<(String, String)> {
    let runs_agy = command.split_whitespace().next().and_then(|s| s.rsplit('/').next()) == Some("agy");
    match agent {
        "codex" => Some((
            format!("{command} --config 'tui.terminal_title=[\"thread-id\"]'"),
            "title".into(),
        )),
        // Antigravity in the place of Gemini's own CLI would refuse this option and close at once.
        "gemini" if !runs_agy => {
            let uuid = uuid_v4();
            Some((format!("{command} --session-id {uuid}"), uuid))
        }
        "gemini" | "agy" | "antigravity" if runs_agy && !command.contains("--settings") => {
            let settings = serde_json::json!({"title":{"type":"command","enabled":true,"command":AGY_TITLE}});
            Some((format!("{command} --settings {}", shell_quote(&settings.to_string())), "title".into()))
        }
        _ => None,
    }
}

pub(crate) fn uuid_v4() -> String {
    let n: u128 = rand::random();
    let n = (n & !(0xf << 76 | 3 << 62)) | (4 << 76 | 2 << 62);
    let s = format!("{n:032x}");
    format!("{}-{}-{}-{}-{}", &s[..8], &s[8..12], &s[12..16], &s[16..20], &s[20..])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_new_cli_launch_gets_a_selector() {
        let (cmd, id) = options("gemini", "gemini").unwrap();
        assert!(crate::conversations::is_session_id(&id));
        assert!(cmd.ends_with(&format!("--session-id {id}")));
        assert_ne!(id, options("gemini", "gemini").unwrap().1);
        assert!(options("codex", "codex -c 'a=1'").unwrap().0.starts_with("codex -c 'a=1' --config "));
        assert!(options("agy", "agy").unwrap().0.contains("conversation_id"));
        assert!(options("agy", "other").is_none());
        // Gemini's place taken by Antigravity.
        let (cmd, selector) = options("gemini", "/usr/local/bin/agy --model=x").unwrap();
        assert!(cmd.starts_with("/usr/local/bin/agy --model=x --settings ") && !cmd.contains("--session-id"), "{cmd}");
        assert_eq!(selector, "title");
        assert!(options("shell", "").is_none());
    }
}
