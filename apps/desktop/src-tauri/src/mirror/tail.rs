//! The end of a Claude conversation: what it was asked last, what it answered, and
//! whether the turn broke off on the limit of the account. Hooks do not tell the
//! last one, and on the screen Claude waiting for a reset looks like Claude at work.
use serde_json::Value;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

/// Enough for the end of a turn; the conversation of a night has many megabytes.
pub(crate) const END: u64 = 512 * 1024;
/// Enough for a whole turn, however long.
pub(crate) const LONG: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Tail {
    /// The last message to Claude; empty when it lies further back than was read.
    pub prompt: String,
    /// Everything Claude has written since.
    pub answer: String,
    /// The turn ended on a used-up limit.
    pub limit: bool,
    /// What Claude said about that limit, and when (Unix ms).
    pub limit_said: String,
    pub limit_at: Option<i64>,
    /// Claude itself went on with the turn after the limit came back.
    pub woke: bool,
}

/// The last `window` bytes of the conversation, but nothing before `from`.
pub(crate) fn read(path: &Path, from: u64, window: u64) -> Option<Tail> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    // A shorter file is another one: nothing in it was seen before.
    let from = if from > len { 0 } else { from };
    file.seek(SeekFrom::Start(from.max(len.saturating_sub(window)))).ok()?;
    let mut bytes = Vec::new();
    file.take(window).read_to_end(&mut bytes).ok()?;
    let mut tail = Tail::default();
    // A line cut at either end is no JSON, so it falls out by itself.
    for v in String::from_utf8_lossy(&bytes).lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
        if v["isSidechain"] == true {
            continue; // helpers of the agent have conversations of their own
        }
        match v["type"].as_str() {
            Some("user") => tail.user(&v),
            Some("assistant") => tail.assistant(&v),
            _ => {}
        }
    }
    Some(tail)
}

/// The words of a message, without tool calls and their results.
fn words(v: &Value) -> String {
    let content = &v["message"]["content"];
    let blocks = content.as_array().map(Vec::as_slice).unwrap_or_default();
    let text: Vec<&str> = content.as_str().into_iter().chain(blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str())).collect();
    text.join("\n").trim().to_string()
}

impl Tail {
    fn user(&mut self, v: &Value) {
        if v["isMeta"] == true || v["isCompactSummary"] == true {
            if v["origin"]["kind"] == "auto-continuation" {
                (self.limit, self.woke) = (false, true);
            }
            return;
        }
        let text = words(v);
        // Without `origin`, Claude's own notes begin with a tag.
        let own = match v["origin"]["kind"].as_str() {
            Some(kind) => kind != "human",
            None => text.starts_with('<'),
        };
        if !own && !text.is_empty() && !text.starts_with("[Request interrupted by user") {
            *self = Self { prompt: text, ..Self::default() };
        }
    }

    fn assistant(&mut self, v: &Value) {
        let text = words(v);
        if v["isApiErrorMessage"] == true {
            // The same error also means a server that is busy for a moment.
            self.limit = v["error"] == "rate_limit" && !text.contains("not your usage limit");
            self.limit_at = v["timestamp"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.timestamp_millis());
            self.limit_said = text;
            return;
        }
        self.limit = false;
        if !text.is_empty() {
            if !self.answer.is_empty() {
                self.answer.push_str("\n\n");
            }
            self.answer.push_str(&text);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // Shapes of real records (December 2026); the words are made up.
    fn asked(text: &str) -> Value {
        json!({"type":"user","isSidechain":false,"origin":{"kind":"human"},"message":{"role":"user","content":text}})
    }

    fn says(text: &str) -> Value {
        json!({"type":"assistant","isSidechain":false,"message":{"role":"assistant","model":"claude-opus-5-6","content":[{"type":"text","text":text}]}})
    }

    fn error(text: &str) -> Value {
        json!({"type":"assistant","isSidechain":false,"error":"rate_limit","isApiErrorMessage":true,"apiErrorStatus":429,
            "message":{"role":"assistant","model":"<synthetic>","content":[{"type":"text","text":text}]}})
    }

    const SPENT: &str = "You've hit your 5-hour limit · resets 8am (Europe/Warsaw)";

    fn told(records: &[Value]) -> Tail {
        let t = tempfile::NamedTempFile::new().unwrap();
        let text: String = records.iter().map(|r| format!("{r}\n")).collect();
        std::fs::write(t.path(), text).unwrap();
        read(t.path(), 0, END).unwrap()
    }

    #[test]
    fn a_turn_that_ended_on_the_limit_is_told_apart() {
        let t = told(&[asked("Napraw VAT"), says("Czytam cart.ts."), error(SPENT)]);
        assert_eq!((t.prompt.as_str(), t.answer.as_str(), t.limit, t.woke), ("Napraw VAT", "Czytam cart.ts.", true, false));
        // Claude adds its own notices after the error.
        let notice = json!({"type":"system","subtype":"informational","content":"Goal paused · usage limit reached","isMeta":false});
        assert!(told(&[asked("Napraw VAT"), error(SPENT), notice]).limit);
        assert!(!told(&[asked("Napraw VAT"), error(SPENT), asked("Dalej")]).limit, "a new message starts a new turn");
        assert!(!told(&[asked("Napraw VAT"), error(SPENT), says("Już działa.")]).limit);
    }

    #[test]
    fn words_about_a_limit_and_other_errors_are_not_a_limit() {
        assert!(!told(&[asked("Napraw VAT"), says(SPENT)]).limit);
        assert!(!told(&[asked("Napraw VAT"), error("Server is temporarily limiting requests (not your usage limit)")]).limit);
        let mut other = error("API Error: 500");
        other["error"] = json!("server_error");
        let t = told(&[asked("Napraw VAT"), other]);
        assert_eq!((t.limit, t.answer.as_str()), (false, ""), "an error is no answer");
    }

    #[test]
    fn claude_going_on_by_itself_after_the_reset_is_noticed() {
        let goes_on = json!({"type":"user","isMeta":true,"isSidechain":false,"promptSource":"system","origin":{"kind":"auto-continuation"},
            "message":{"role":"user","content":"Your usage limit has reset. Continue."}});
        let t = told(&[asked("Napraw VAT"), error(SPENT), goes_on.clone()]);
        assert_eq!((t.prompt.as_str(), t.limit, t.woke), ("Napraw VAT", false, true));
        assert!(!told(&[asked("Napraw VAT"), error(SPENT), goes_on, asked("Zostaw to")]).woke);
    }

    #[test]
    fn only_messages_and_answers_of_this_conversation_count() {
        let tool = json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"cart.ts"}]}});
        let mut helper = asked("Zadanie pomocnika");
        helper["isSidechain"] = json!(true);
        let mut its_error = error(SPENT);
        its_error["isSidechain"] = json!(true);
        let meta = json!({"type":"user","isMeta":true,"message":{"content":"<system-reminder>…</system-reminder>"}});
        let command = json!({"type":"user","message":{"content":"<local-command-stdout>ok</local-command-stdout>"}});
        let stopped = json!({"type":"user","message":{"content":[{"type":"text","text":"[Request interrupted by user]"}]}});
        let t = told(&[asked("Napraw VAT"), says("Raz."), tool, helper, its_error, meta, command, says("Dwa."), stopped]);
        assert_eq!((t.prompt.as_str(), t.answer.as_str(), t.limit), ("Napraw VAT", "Raz.\n\nDwa.", false));
    }

    #[test]
    fn a_cut_first_line_does_no_harm() {
        let t = tempfile::NamedTempFile::new().unwrap();
        let (long, last) = (format!("{}\n", says(&"ż".repeat(3000))), format!("{}\n", asked("Napraw VAT")));
        std::fs::write(t.path(), format!("{long}{last}{}\n", error(SPENT))).unwrap();
        // The window begins inside the first line, and inside one of its letters.
        for cut in 0..2 {
            let tail = read(t.path(), 0, 2000 + cut).unwrap();
            assert_eq!((tail.prompt.as_str(), tail.limit), ("Napraw VAT", true));
        }
        // A line still being written is left for the next look.
        std::fs::write(t.path(), format!("{last}{}", &long[..100])).unwrap();
        assert_eq!(read(t.path(), 0, END).unwrap().prompt, "Napraw VAT");
        assert_eq!(read(Path::new("/nie/ma"), 0, END), None);
    }

    /// Desk pasted something new: the limit of the turn before says nothing about it.
    #[test]
    fn nothing_before_the_given_place_counts() {
        let t = tempfile::NamedTempFile::new().unwrap();
        let old = format!("{}\n{}\n", asked("Napraw VAT"), error(SPENT));
        std::fs::write(t.path(), &old).unwrap();
        assert_eq!(read(t.path(), old.len() as u64, END), Some(Tail::default()));
        std::fs::write(t.path(), format!("{old}{}\n", asked("Dokończ"))).unwrap();
        assert_eq!(read(t.path(), old.len() as u64, END).unwrap().prompt, "Dokończ");
    }
}
