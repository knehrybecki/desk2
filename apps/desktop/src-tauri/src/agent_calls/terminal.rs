use crate::tmux::CallFrame;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Agent {
    Claude,
    Codex,
    Antigravity,
    OpenCode,
}

impl Agent {
    pub(super) fn from_id(id: &str) -> Option<Self> {
        match id {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "agy" | "antigravity" => Some(Self::Antigravity),
            "opencode" => Some(Self::OpenCode),
            _ => None,
        }
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Claude => "Claude",
            Self::Codex => "Codex",
            Self::Antigravity => "Antigravity",
            Self::OpenCode => "OpenCode",
        }
    }

    pub(super) fn check_command(self, command: &str) -> Result<(), String> {
        let matches = match self {
            Self::Claude => crate::tmux::is_claude_process_name(command),
            Self::Codex => command == "codex",
            Self::Antigravity => matches!(command, "agy" | "antigravity"),
            Self::OpenCode => command == "opencode",
        };
        matches.then_some(()).ok_or_else(|| {
            "Nie można potwierdzić, że agent nadal działa w panelu połączenia.".into()
        })
    }

    pub(super) fn check_input(self, frame: &CallFrame, draft: Option<&str>) -> Result<(), String> {
        self.check_command(&frame.command)?;
        let rows: Vec<_> = frame.text.lines().collect();
        let Some(composer) = self.composer(frame, &rows) else {
            return Err("Agent nie czeka na wiadomość w terminalu.".into());
        };
        if match draft {
            Some(draft) => composer.text == draft,
            None => self.empty(&composer.text) && composer.at_start,
        } {
            Ok(())
        } else {
            Err("Pole wiadomości w terminalu zmieniło się. Sprawdź je przed wysłaniem.".into())
        }
    }

    fn empty(self, text: &str) -> bool {
        if text.is_empty() {
            return true;
        }
        match self {
            Self::Codex => {
                matches!(
                    text,
                    "Ask Codex to do anything"
                        | "Ask a follow-up question"
                        | "Explain this codebase"
                ) || (text.starts_with("Try \"") && text.ends_with('"'))
                    || (text.starts_with("Try “") && text.ends_with('”'))
            }
            Self::Antigravity => {
                let mode = text.split_once(" mode: ").map(|(mode, _)| mode);
                matches!(
                    mode,
                    Some("Auto" | "Accept-edits" | "Plan" | "Request-review" | "Best-of-N")
                ) && text.ends_with("(shift+tab to cycle)")
            }
            Self::OpenCode => {
                text == "Ask anything…"
                    || (text.starts_with("Ask anything… \"") && text.ends_with('"'))
            }
            Self::Claude => false,
        }
    }

    fn composer(self, frame: &CallFrame, rows: &[&str]) -> Option<Composer> {
        let cursor = frame.cursor?;
        let visible = frame.visible_start;
        let line = rows.get(cursor)?.trim_start();
        let indent = rows[cursor].len() - line.len();
        let (start, end, text, margin) = match self {
            Self::Codex => {
                let start = (visible..=cursor)
                    .rev()
                    .find(|&i| after_prompt(rows[i], '›').is_some())?;
                let end = cursor
                    + 1
                    + rows[cursor + 1..]
                        .iter()
                        .take_while(|row| !row.trim().is_empty() && row.starts_with("  "))
                        .count();
                // A normal Codex status line is separate from the prompt.
                // Leave it out of the draft even when it follows without a blank row.
                let end = (cursor + 1..end)
                    .find(|&i| rows[i].contains(" · "))
                    .unwrap_or(end);
                let text = join_body(after_prompt(rows[start], '›')?, &rows[start + 1..end]);
                (start, end, text, 2)
            }
            Self::Antigravity => {
                let top = (visible..cursor).rev().find(|&i| is_rule(rows[i]))?;
                let bottom = (cursor + 1..rows.len()).find(|&i| is_rule(rows[i]))?;
                let start = top + 1;
                let footer = rows[bottom + 1..]
                    .iter()
                    .find(|row| !row.trim().is_empty())?;
                if !footer.trim_start().starts_with("? for shortcuts") {
                    return None;
                }
                let text = join_body(after_prompt(rows[start], '>')?, &rows[start + 1..bottom]);
                (start, bottom, text, 2)
            }
            Self::OpenCode => {
                let in_gutter = |row: &str| gutter(row).is_some();
                let top = (visible..cursor)
                    .rev()
                    .take_while(|&i| in_gutter(rows[i]))
                    .last()?;
                let end = cursor
                    + 1
                    + rows[cursor + 1..]
                        .iter()
                        .take_while(|row| in_gutter(row))
                        .count();
                let start = top + 1;
                let spacer = (cursor + 1..end)
                    .rev()
                    .find(|&i| gutter(rows[i]) == Some(""))?;
                let metadata = gutter(*rows.get(spacer + 1)?)?;
                if gutter(rows[top]) != Some("")
                    || !metadata.contains(" · ")
                    || metadata.starts_with("Shell")
                    || !rows[end..]
                        .iter()
                        .any(|row| row.contains("ctrl+p commands"))
                {
                    return None;
                }
                let text = rows[start..spacer]
                    .iter()
                    .filter_map(|row| gutter(row))
                    .collect::<Vec<_>>()
                    .join(" ");
                (start, end, text, 3)
            }
            Self::Claude => return None,
        };
        if start > cursor || blocked(self, &rows[visible..start], &rows[end..]) {
            return None;
        }
        Some(Composer {
            start,
            text,
            at_start: cursor == start && frame.cursor_column <= indent + margin,
        })
    }

    pub(super) fn echo_count(self, frame: &CallFrame, text: &str) -> usize {
        let rows: Vec<_> = frame.text.lines().collect();
        let before = self
            .composer(frame, &rows)
            .map_or(0, |composer| composer.start);
        self.echoes(&rows[..before], text).count()
    }

    pub(super) fn reply(
        self,
        frame: &CallFrame,
        text: &str,
        previous_echoes: usize,
    ) -> Option<String> {
        let rows: Vec<_> = frame.text.lines().collect();
        let composer = self.composer(frame, &rows)?;
        if !self.empty(&composer.text) || !composer.at_start {
            return None;
        }
        let before = &rows[..composer.start];
        let last = self.echoes(before, text).nth(previous_echoes)?;
        let reply = &before[last + 1..];
        // A later prompt belongs to another turn, even in the same pane.
        if reply
            .iter()
            .any(|line| self.user_line(line).is_some_and(|text| !text.is_empty()))
        {
            return None;
        }
        let text = match self {
            Self::Codex => codex_reply(reply)?,
            Self::Antigravity => {
                let end = reply.iter().position(|row| is_rule(row))?;
                let rows = &reply[..end];
                if rows.iter().any(|row| row.trim_start().starts_with('⚠')) {
                    return None;
                }
                rows.iter()
                    .take_while(|line| !line.trim_start().starts_with("└ Tip:"))
                    .copied()
                    .collect::<Vec<_>>()
                    .join("\n")
            }
            Self::OpenCode => {
                let end = reply.iter().rposition(|row| opencode_completion(row))?;
                reply[..end]
                    .iter()
                    .filter(|row| {
                        let row = row.trim_start();
                        !row.starts_with("+ Thought") && !row.starts_with('┃')
                    })
                    .copied()
                    .collect::<Vec<_>>()
                    .join("\n")
            }
            Self::Claude => return None,
        };
        let text = crate::mirror::sanitize(text.trim());
        (!text.is_empty()).then_some(text)
    }

    fn user_line(self, line: &str) -> Option<&str> {
        match self {
            Self::Codex => after_prompt(line, '›'),
            Self::Antigravity => after_prompt(line, '>'),
            Self::OpenCode => gutter(line).filter(|text| !text.contains(" · ")),
            Self::Claude => None,
        }
    }

    fn echoes<'a>(self, rows: &'a [&str], text: &'a str) -> impl Iterator<Item = usize> + 'a {
        // The text is sent as one line. The TUI may wrap it across display rows.
        rows.iter().enumerate().filter_map(move |(start, row)| {
            let first = self.user_line(row)?;
            if first.is_empty() || !text.starts_with(first) {
                return None;
            }
            let mut shown = first.to_owned();
            let mut index = start;
            while shown != text && text.starts_with(&shown) {
                index += 1;
                let row = rows.get(index)?;
                let part = match self {
                    Self::OpenCode => self.user_line(row)?,
                    _ => row.strip_prefix("  ")?.trim(),
                };
                if part.is_empty() {
                    return None;
                }
                if text[shown.len()..].starts_with(' ') {
                    shown.push(' ');
                }
                shown.push_str(part);
            }
            (shown == text).then_some(index)
        })
    }
}

struct Composer {
    start: usize,
    text: String,
    at_start: bool,
}

fn after_prompt(line: &str, prompt: char) -> Option<&str> {
    let tail = line.trim().strip_prefix(prompt)?;
    if tail.is_empty() || tail.starts_with(' ') {
        Some(tail.trim())
    } else {
        None
    }
}

fn gutter(line: &str) -> Option<&str> {
    line.trim().strip_prefix('┃').map(str::trim)
}

fn join_body(first: &str, continuation: &[&str]) -> String {
    std::iter::once(first)
        .chain(continuation.iter().map(|row| row.trim()))
        .filter(|row| !row.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_rule(line: &str) -> bool {
    let line = line.trim();
    line.starts_with("────────") && (line.chars().all(|c| c == '─') || line.contains(" ctx "))
}

fn blocked(agent: Agent, above: &[&str], below: &[&str]) -> bool {
    below
        .iter()
        .chain(
            above
                .iter()
                .rev()
                .filter(|line| !line.trim().is_empty())
                .take(3),
        )
        .any(|line| {
            let line = line.trim().to_ascii_lowercase();
            line.contains("esc to cancel")
                || line.contains("esc to dismiss")
                || line.contains("enter to select")
                || line.contains("enter to confirm")
                || line.contains("enter to approve")
                || line.contains("yes, proceed")
                || line.contains("↑/↓")
                || line.contains("to interrupt)")
                || (agent == Agent::OpenCode
                    && (line.contains("esc interrupt") || line.contains("esc esc")))
                || line.starts_with(|c| matches!(c, '\u{2800}'..='\u{28ff}'))
        })
}

fn opencode_completion(row: &str) -> bool {
    let fields = row.split(" · ").collect::<Vec<_>>();
    fields.len() >= 3
        && fields[2]
            .trim()
            .strip_suffix('s')
            .is_some_and(|seconds| seconds.parse::<f32>().is_ok())
}

fn codex_reply(rows: &[&str]) -> Option<String> {
    let (index, first) = rows
        .iter()
        .enumerate()
        .rev()
        .find_map(|(i, row)| row.trim_start().strip_prefix("• ").map(|text| (i, text)))?;
    if [
        "Ran ", "Explored", "Edited ", "Called ", "Working", "Error:",
    ]
    .iter()
    .any(|prefix| first.starts_with(prefix))
    {
        return None;
    }
    Some(
        std::iter::once(first)
            .chain(rows[index + 1..].iter().map(|line| line.trim()))
            .take_while(|line| !line.starts_with("─") && !line.starts_with('╭'))
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(command: &str, text: &str, cursor: usize, cursor_column: usize) -> CallFrame {
        CallFrame {
            text: text.into(),
            visible_start: 0,
            cursor: Some(cursor),
            cursor_column,
            command: command.into(),
        }
    }

    #[test]
    fn codex_call_requires_the_empty_composer_then_the_exact_draft() {
        let idle = frame(
            "codex",
            "› Ask Codex to do anything\n\n  model · project\n",
            0,
            2,
        );
        assert!(Agent::Codex.check_input(&idle, None).is_ok());
        let draft = frame(
            "codex",
            "› Continue the work.\n\n  model · project\n",
            0,
            20,
        );
        assert!(Agent::Codex.check_input(&draft, None).is_err());
        assert!(
            Agent::Codex
                .check_input(&draft, Some("Continue the work."))
                .is_ok()
        );
        assert!(
            Agent::Codex
                .check_input(&draft, Some("Another message."))
                .is_err()
        );
        let approval = frame(
            "codex",
            "Approve command?\n› Yes, proceed\n  No\n  Enter to approve",
            1,
            2,
        );
        assert!(
            Agent::Codex
                .check_input(&approval, Some("Yes, proceed"))
                .is_err()
        );
    }

    #[test]
    fn antigravity_call_uses_the_framed_composer_and_refuses_a_picker() {
        let idle = frame("agy", "────────\n>\n────────\n? for shortcuts\n", 1, 2);
        let draft = frame(
            "agy",
            "────────\n> Continue the work.\n────────\n? for shortcuts\n",
            1,
            20,
        );
        let approval = frame(
            "agy",
            "────────\n> 1. Yes, run command\n  2. No\n────────\n↑/↓ enter select",
            1,
            2,
        );
        assert!(Agent::Antigravity.check_input(&idle, None).is_ok());
        assert!(
            Agent::Antigravity
                .check_input(&draft, Some("Continue the work."))
                .is_ok()
        );
        assert!(
            Agent::Antigravity
                .check_input(&approval, Some("1. Yes, run command"))
                .is_err()
        );
    }

    #[test]
    fn opencode_call_uses_the_agent_composer_and_refuses_shell_mode() {
        let idle = frame(
            "opencode",
            "  ┃\n  ┃  Ask anything…\n  ┃\n  ┃  Build · model\n  ctrl+p commands",
            1,
            5,
        );
        let draft = frame(
            "opencode",
            "  ┃\n  ┃  Continue the work.\n  ┃\n  ┃  Build · model\n  ctrl+p commands",
            1,
            23,
        );
        let shell = frame(
            "opencode",
            "  ┃\n  ┃  Continue the work.\n  ┃\n  ┃  Shell · model\n  ctrl+p commands",
            1,
            23,
        );
        assert!(Agent::OpenCode.check_input(&idle, None).is_ok());
        assert!(
            Agent::OpenCode
                .check_input(&draft, Some("Continue the work."))
                .is_ok()
        );
        assert!(
            Agent::OpenCode
                .check_input(&shell, Some("Continue the work."))
                .is_err()
        );
        assert!(
            Agent::Codex
                .check_input(&draft, Some("Continue the work."))
                .is_err()
        );
    }

    #[test]
    fn each_terminal_reads_only_the_response_to_the_delivered_call_message() {
        let cases = [
            (
                Agent::Codex,
                frame(
                    "codex",
                    "› Continue the work.\n• Old reply\n› Continue the work.\n• New reply\n\n› Ask Codex to do anything\n\n  model · project",
                    5,
                    2,
                ),
            ),
            (
                Agent::Antigravity,
                frame(
                    "agy",
                    "> Continue the work.\n  Old reply\n> Continue the work.\n  New reply\n────────\n>\n────────\n? for shortcuts",
                    5,
                    2,
                ),
            ),
            (
                Agent::OpenCode,
                frame(
                    "opencode",
                    "  ┃ Continue the work.\n    Old reply\n  ┃ Continue the work.\n  ┃\n    + Thought · 1ms\n    New reply\n    Build · model · 1.2s\n  ┃\n  ┃\n  ┃\n  ┃ Build · model\n  ctrl+p commands",
                    8,
                    5,
                ),
            ),
        ];
        for (agent, completed) in cases {
            assert_eq!(
                agent.reply(&completed, "Continue the work.", 1).as_deref(),
                Some("New reply"),
                "{agent:?}"
            );
            assert_eq!(
                agent.reply(&completed, "Prior session text", 0),
                None,
                "{agent:?}"
            );
            assert_eq!(
                agent.reply(&completed, "Continue the work.", 2),
                None,
                "{agent:?}"
            );
        }
    }
}
