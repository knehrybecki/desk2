//! Approval buttons describe a specific visible terminal prompt. Never send
//! Enter for an unrecognised or persistent choice, or for a changed prompt.
use super::{ChatEvent, ChatPane};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Dialog {
    title: String,
    body: String,
    once: bool,
}

fn selected(line: &str) -> Option<&str> {
    let line = line.trim_start_matches(['│', '┃', ' ']);
    let line = line.strip_prefix(['›', '❯', '>', '●'])?.trim();
    Some(line.strip_prefix("1.").unwrap_or(line).trim().trim_end_matches('│').trim())
}

impl Dialog {
    pub fn read(agent: &str, title: &str, screen: &str) -> Option<Self> {
        let lines: Vec<_> = screen.trim().lines().map(str::trim).collect();
        let last = *lines.last()?;
        let (start, once) = match agent {
            "codex" => {
                let question = lines.iter().rposition(|l|
                    l.starts_with("Would you like to run the following command?")
                    || l.starts_with("Would you like to make the following edits?")
                    || l.starts_with("Would you like to grant these permissions?")
                    || l.starts_with("Would you like to send input to ")
                    || l.starts_with("Do you want to approve network access to ")
                    || l.starts_with("Allow this request?"))?;
                let choices = &lines[question + 1..];
                let end = last.to_ascii_lowercase();
                if !end.contains("esc to cancel") || !end.contains("enter to")
                    || !choices.iter().any(|l| l.contains(". No,") || l.contains(". Cancel"))
                    || !choices.iter().any(|l| l.contains("1. Yes,") || l.contains("1. Allow ")) {
                    return None;
                }
                let once = choices.iter().filter_map(|line| selected(line)).any(|label| {
                    let label = label.strip_suffix(" (y)").unwrap_or(label);
                    matches!(label, "Yes, proceed" | "Yes, just this once" | "Yes, grant these permissions for this turn")
                        || (label.starts_with("Allow ") && label.trim_start_matches("Allow ").trim() == "Run the tool and continue")
                });
                (question, once)
            }
            "gemini" => {
                let i = lines.iter().rposition(|l| l.contains("Allow once"))?;
                if !lines[i..].iter().any(|l| l.contains("No, suggest changes (esc)")) {
                    return None;
                }
                let once = selected(lines[i]) == Some("Allow once");
                (i.saturating_sub(12), once)
            }
            "agy" | "antigravity" => {
                let keys = last.to_ascii_lowercase();
                if !(keys.contains("y") && keys.contains("n")
                    && (keys.contains("allow once") || keys.contains("approve"))
                    && (keys.contains("deny") || keys.contains("reject"))
                    && (keys.contains("[y]") && keys.contains("[n]") || keys.contains("(y)") && keys.contains("(n)"))) {
                    return None;
                }
                (lines.len().saturating_sub(14), true)
            }
            _ => return None,
        };
        Some(Self { title: title.into(), body: lines[start..].join("\n"), once })
    }

    pub fn key(&self, agent: &str, allow: bool) -> Option<&'static str> {
        if allow && !self.once { return None; }
        Some(match (agent, allow) {
            ("agy" | "antigravity", true) => "y",
            ("agy" | "antigravity", false) => "n",
            (_, true) => "Enter",
            (_, false) => "Escape",
        })
    }
}

#[derive(Default)]
pub(super) struct Pending {
    shown: Option<(String, Dialog)>,
    consumed: bool,
}

impl Pending {
    pub fn update(&mut self, pane: &ChatPane, current: Option<Dialog>, out: &mut Vec<ChatEvent>) {
        if self.shown.as_ref().map(|(_, d)| d) == current.as_ref() { return; }
        if let Some((id, _)) = self.shown.take() && !self.consumed {
            out.push(ChatEvent::PermissionCancelled { id });
        }
        self.consumed = false;
        if let Some(dialog) = current {
            let id = format!("perm:{:032x}", rand::random::<u128>());
            out.push(ChatEvent::PermissionRequest {
                id: id.clone(), tool: pane.agent.clone(), summary: dialog.body.clone(),
                cwd: Some(pane.cwd.display().to_string()), always_rule: None, brake: Vec::new(),
            });
            self.shown = Some((id, dialog));
        }
    }

    pub fn consume(&mut self, id: &str) -> Option<&Dialog> {
        let (shown, dialog) = self.shown.as_ref()?;
        if self.consumed || shown != id { return None; }
        self.consumed = true;
        Some(dialog)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SCREEN: &str = "Would you like to run the following command?\n $ pwd\n› 1. Yes, proceed (y)\n  2. Yes, always\n 3. No, and tell Codex what to do differently (esc)\n Press enter to confirm or esc to cancel";

    #[test]
    fn codex_approval_requires_the_visible_once_choice_and_same_request() {
        let read = |s: &str| Dialog::read("codex", "one", s);
        let d = read(SCREEN).unwrap();
        assert_eq!(d.key("codex", true), Some("Enter"));
        assert_eq!(d.key("codex", false), Some("Escape"));
        assert_ne!(d, read(&SCREEN.replace("pwd", "ls")).unwrap());
        assert_ne!(d, Dialog::read("codex", "two", SCREEN).unwrap());
        assert_eq!(read(&SCREEN.replace("› 1.", "1.").replace("  2.", "› 2.")).unwrap().key("codex", true), None);
        assert!(read(&format!("{SCREEN}\n› next prompt")).is_none());
        let mut pending = Pending::default();
        let mut events = Vec::new();
        let pane = ChatPane { agent: "codex".into(), ..Default::default() };
        pending.update(&pane, Some(d), &mut events);
        pending.update(&pane, read(SCREEN), &mut events);
        let [ChatEvent::PermissionRequest { id, summary, .. }] = events.as_slice() else { panic!() };
        assert!(summary.contains("pwd"));
        let old = id.clone();
        events.clear();
        pending.update(&pane, read(&SCREEN.replace("pwd", "ls")), &mut events);
        assert!(pending.consume(&old).is_none());
        let [ChatEvent::PermissionCancelled { .. }, ChatEvent::PermissionRequest { id, .. }] = events.as_slice() else { panic!() };
        assert!(pending.consume(id).is_some());
        assert!(pending.consume(id).is_none());
    }

    #[test]
    fn other_cli_keys_require_recognised_dialogs() {
        let gemini = Dialog::read("gemini", "", "Allow execution of pwd?\n● 1. Allow once\n  2. No, suggest changes (esc)").unwrap();
        assert_eq!(gemini.key("gemini", true), Some("Enter"));
        let agy = Dialog::read("agy", "", "pwd\n[y] Allow once  [n] Deny").unwrap();
        assert_eq!(agy.key("agy", true), Some("y"));
        assert_eq!(agy.key("agy", false), Some("n"));
        assert!(Dialog::read("agy", "", "allow?").is_none());
    }
}
