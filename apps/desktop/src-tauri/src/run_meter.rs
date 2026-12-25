//! Bounded NDJSON accounting for headless CLI runs. Usage is reported, not inferred cost.
use serde_json::Value;

#[derive(Default)]
pub struct Meter {
    pub text: String, pub tokens: u64, pub reported: bool, pub error: Option<String>,
    /// Tools that were refused because nobody was there to allow them.
    pub denied: Vec<String>,
    /// Tool calls Mistral Vibe reported, and which tools they were: what a run cut short had done.
    pub steps: u32,
    pub used: Vec<String>,
    messages: std::collections::BTreeMap<String, u64>,
    chars: u64,
    /// Calls the safety brake refused. The bot has its permissions, and each of these waits on Start by itself.
    braked: Vec<String>,
}
impl Meter {
    pub fn line(&mut self, line: &str) {
        self.chars = self.chars.saturating_add(line.chars().count() as u64);
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            self.append(line); self.append("\n");
            return;
        };
        let usage = v.get("usage").or_else(|| v.pointer("/message/usage")).or_else(|| v.get("stats")).or_else(|| v.pointer("/result/usage")).or_else(|| v.pointer("/part/tokens"));
        if let Some(u) = usage {
            let input = u.get("input_tokens").or_else(|| u.get("inputTokens")).and_then(Value::as_u64).unwrap_or(0);
            let output = u.get("output_tokens").or_else(|| u.get("outputTokens")).and_then(Value::as_u64).unwrap_or(0);
            let total = u.get("total_tokens").or_else(|| u.get("totalTokens")).and_then(Value::as_u64)
                .unwrap_or(input.saturating_add(output));
            if total > 0 {
                if let Some(id) = v.pointer("/message/id").and_then(Value::as_str) {
                    let value = self.messages.entry(id.into()).or_default();
                    *value = (*value).max(total);
                    let all = self.messages.values().fold(0u64, |sum, n| sum.saturating_add(*n));
                    self.tokens = self.tokens.max(all);
                } else { self.tokens = self.tokens.max(total); }
                self.reported = true;
            }
        }
        // Antigravity: everything that counts is in its last record.
        if let ("result", Some(end)) = (v.get("event").and_then(Value::as_str).unwrap_or(""), v.get("result").filter(|r| r.is_object())) {
            let text = |name: &str| end.get(name).and_then(Value::as_str).filter(|t| !t.trim().is_empty());
            if end.get("status").and_then(Value::as_str) != Some("SUCCESS") {
                self.error = Some(text("error").or_else(|| end.pointer("/error/message").and_then(Value::as_str)).unwrap_or("Błąd agenta").into());
            }
            for action in end.get("denied_actions").and_then(Value::as_array).into_iter().flatten() {
                if let Some(tool) = action.get("action").and_then(Value::as_str) { self.refused(tool); }
            }
            if let Some(answer) = text("response") { self.text.clear(); self.append(answer.trim()); }
            return;
        }
        let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
        if matches!(kind, "error" | "turn.failed") || v.get("is_error").and_then(Value::as_bool) == Some(true) {
            self.error = Some(v.get("error").and_then(Value::as_str)
                .or_else(|| v.pointer("/error/message").and_then(Value::as_str))
                .or_else(|| v.pointer("/error/data/message").and_then(Value::as_str))
                .or_else(|| v.get("message").and_then(Value::as_str))
                .or_else(|| v.get("result").and_then(Value::as_str)).unwrap_or("Błąd agenta").into());
        }
        for block in v.pointer("/message/content").filter(|_| kind == "user").and_then(Value::as_array).into_iter().flatten() {
            let of_brake = block["is_error"] == true && block["content"].to_string().contains(crate::brake::hook::NAME);
            if let Some(id) = block["tool_use_id"].as_str().filter(|_| of_brake) { self.braked.push(id.into()); }
        }
        // Claude lists them in its result; Vibe says it of each call.
        let refused = v.get("permission_denials").and_then(Value::as_array).into_iter().flatten()
            .filter(|d| !self.braked.iter().any(|id| d["tool_use_id"] == id.as_str())).filter_map(|d| d.get("tool_name"))
            .chain(v.get("title").filter(|_| kind == "effect" && v.pointer("/state/error/code").and_then(Value::as_str) == Some("tool_denied")));
        for tool in refused.filter_map(Value::as_str).map(String::from).collect::<Vec<_>>() { self.refused(&tool); }
        if kind == "effect" {
            self.steps = self.steps.saturating_add(1);
            if let Some(tool) = v.get("title").and_then(Value::as_str).filter(|t| self.used.len() < 8 && !self.used.iter().any(|u| u == t)) {
                self.used.push(tool.chars().take(80).collect());
            }
        }
        if kind == "assistant" {
            if let Some(content) = v.pointer("/message/content").and_then(Value::as_array) {
                for block in content { if let Some(t) = block.get("text").and_then(Value::as_str) { self.append(t); } }
            }
        } else if kind == "item.completed" && v.pointer("/item/type").and_then(Value::as_str) == Some("agent_message") {
            if let Some(t) = v.pointer("/item/text").and_then(Value::as_str) { self.append(t); }
        } else if let (true, Some(content)) = (kind == "message", v.get("content").and_then(Value::as_array)) {
            // Mistral Vibe: whole messages, the user's own among them. Only the last one is the answer,
            // those before it say what the agent is about to do.
            if v.get("role").and_then(Value::as_str) == Some("assistant") {
                self.text.clear();
                for block in content { if let Some(t) = block.get("text").and_then(Value::as_str) { self.append(t); } }
            }
        } else if matches!(kind, "message" | "text" | "text_delta") {
            if let Some(t) = v.get("content").or_else(|| v.get("text")).or_else(|| v.pointer("/part/text")).and_then(Value::as_str) { self.append(t); }
        } else if self.text.is_empty() {
            if let Some(t) = v.get("result").or_else(|| v.get("response")).and_then(Value::as_str) { self.append(t); }
        }
    }
    /// CLI usage wins; without it the explicitly labelled fallback is a text estimate.
    pub fn accounted(&self, input: u64) -> u64 {
        if self.reported { self.tokens } else { input.saturating_add(self.chars.div_ceil(4)) }
    }
    fn refused(&mut self, tool: &str) {
        if self.denied.len() < 20 && !self.denied.iter().any(|t| t == tool) { self.denied.push(tool.chars().take(80).collect()); }
    }
    fn append(&mut self, text: &str) {
        let remain = (64 * 1024usize).saturating_sub(self.text.len());
        self.text.push_str(&text[..text.floor_char_boundary(text.len().min(remain))]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn usage_stops_at_reported_limit_and_text_is_not_an_error() {
        let mut m = Meter::default();
        m.line(r#"{"type":"assistant","message":{"content":[{"text":"HTTP 429 is an example"}],"usage":{"input_tokens":80,"output_tokens":20}}}"#);
        assert_eq!(m.tokens, 100); assert_eq!(m.accounted(10), 100); assert!(m.error.is_none());
        m.line(r#"{"type":"error","error":{"message":"quota exhausted"}}"#);
        assert_eq!(m.error.as_deref(), Some("quota exhausted"));
    }
    #[test]
    fn opencode_error_event_is_read_and_limits_are_recognised() {
        // Shape captured from a real `opencode run --format json` (ids and URL removed).
        let mut m = Meter::default();
        m.line(r#"{"type":"error","timestamp":1,"sessionID":"ses_x","error":{"name":"APIError","data":{"message":"Cannot connect to API","isRetryable":true,"metadata":{"url":"http://host/v1"}}}}"#);
        assert_eq!(m.error.as_deref(), Some("Cannot connect to API"));
        let mut m = Meter::default();
        m.line(r#"{"type":"error","sessionID":"ses_x","error":{"name":"APIError","data":{"message":"429 usage limit reached"}}}"#);
        assert!(crate::router::is_limit_error(m.error.as_deref().unwrap()));
    }
    #[test]
    fn vibe_answers_with_its_last_message_without_the_steps_before_it() {
        // Shapes captured from a real `vibe -p --output streaming` 3.2.8 (ids shortened).
        let mut m = Meter::default();
        m.line(r#"{"id":"message-1","type":"message","role":"user","content":[{"type":"text","text":"the task"}],"source":"turn_start","outcome":null}"#);
        m.line(r#"{"id":"reasoning-1","type":"reasoning","text":"I need to open the page"}"#);
        m.line(r#"{"id":"assistant-1","type":"message","role":"assistant","content":[{"type":"text","text":"I will open the page."}],"source":"harness","outcome":{"type":"committed"}}"#);
        m.line(r#"{"id":"effect-1","type":"effect","title":"vibe.web_fetch","state":{"status":"completed","outputText":"page"}}"#);
        assert_eq!(m.text, "I will open the page.");
        m.line(r#"{"id":"assistant-2","type":"message","role":"assistant","content":[{"type":"text","text":"[NO_ACTION] "},{"type":"text","text":"nothing new"}],"source":"harness","outcome":{"type":"committed"}}"#);
        assert_eq!(m.text, "[NO_ACTION] nothing new");
        assert!(m.error.is_none());
    }
    #[test]
    fn refused_tools_are_read_from_claude_and_vibe() {
        // Shapes captured from real runs without a person (ids shortened).
        let mut m = Meter::default();
        m.line(r#"{"type":"result","subtype":"success","is_error":false,"result":"I could not search.","permission_denials":[{"tool_name":"WebSearch","tool_use_id":"a","tool_input":{}},{"tool_name":"WebSearch","tool_use_id":"b","tool_input":{}},{"tool_name":"mcp__desk__browser","tool_use_id":"c","tool_input":{}}]}"#);
        assert_eq!(m.denied, ["WebSearch", "mcp__desk__browser"]);
        assert!(m.error.is_none());
        let mut m = Meter::default();
        m.line(r#"{"id":"effect-1","type":"effect","title":"file_system.bash","state":{"status":"failed","error":{"code":"tool_denied"}}}"#);
        m.line(r#"{"id":"effect-2","type":"effect","title":"vibe.web_fetch","state":{"status":"failed","error":{"code":"timeout"}}}"#);
        assert_eq!(m.denied, ["file_system.bash"]);
        let mut m = Meter::default();
        m.line(r#"{"type":"result","result":"done","permission_denials":[]}"#);
        assert!(m.denied.is_empty());
    }
    #[test]
    fn what_the_safety_brake_refused_is_no_missing_permission() {
        let refusal = |id: &str, text: &str| serde_json::json!({"type":"user","message":{"role":"user","content":[{"type":"tool_result","is_error":true,"tool_use_id":id,"content":text}]}}).to_string();
        let mut m = Meter::default();
        m.line(&refusal("a", "PreToolUse:Bash hook error: Desk's safety brake: not done. A release on GitHub: me/app v1."));
        m.line(&refusal("b", "Claude requested permissions to use Bash, but you haven't granted it yet."));
        m.line(r#"{"type":"result","is_error":false,"result":"done","permission_denials":[{"tool_name":"Bash","tool_use_id":"a"}]}"#);
        assert!(m.denied.is_empty() && m.text == "done");
        m.line(r#"{"type":"result","is_error":false,"result":"done","permission_denials":[{"tool_name":"Bash","tool_use_id":"b"}]}"#);
        assert_eq!(m.denied, ["Bash"]);
    }
    #[test]
    fn antigravity_says_all_in_its_last_record() {
        // Shapes captured from a real `agy --output-format stream-json` 1.6.4 (ids and paths shortened).
        let mut m = Meter::default();
        m.line(r#"{"event":"init","init":{"model":"m","cwd":"/work","permission_mode":"always-proceed","tools":["run_command"]}}"#);
        m.line(r#"{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"I will look."}}"#);
        m.line(r#"{"event":"result","result":{"conversation_id":"c","status":"SUCCESS","response":"Created note.txt\n","num_turns":1,"usage":{"input_tokens":27014,"output_tokens":187,"total_tokens":27201}}}"#);
        assert_eq!((m.text.as_str(), m.tokens, m.reported), ("Created note.txt", 27201, true));
        assert!(m.error.is_none() && m.denied.is_empty());
        // Nobody could agree: it stops there and still calls that a success.
        let mut m = Meter::default();
        m.line(r#"{"event":"result","result":{"status":"SUCCESS","response":"","denied_actions":[{"action":"write_file","display_name":"Edit"},{"action":"command","display_name":"Bash"},{"action":"command","display_name":"Bash"}]}}"#);
        assert_eq!(m.denied, ["write_file", "command"]);
        assert!(m.error.is_none() && m.text.is_empty());
        let mut m = Meter::default();
        m.line(r#"{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"model x is not recognized"}}"#);
        assert_eq!(m.error.as_deref(), Some("model x is not recognized"));
    }
    #[test]
    fn codex_usage_and_final_text_are_read_once() {
        let mut m = Meter::default();
        m.line(r#"{"type":"item.completed","item":{"type":"agent_message","text":"done"}}"#);
        m.line(r#"{"type":"turn.completed","usage":{"input_tokens":200,"output_tokens":40}}"#);
        m.line(r#"{"type":"turn.completed","usage":{"input_tokens":200,"output_tokens":40}}"#);
        assert_eq!(m.tokens, 240); assert_eq!(m.text, "done");
    }
    #[test]
    fn model_calls_are_summed_but_repeated_messages_and_result_are_not_doubled() {
        let mut m = Meter::default();
        for id in ["a", "a", "b"] {
            m.line(&serde_json::json!({"type":"assistant","message":{"id":id,"usage":{"input_tokens":80,"output_tokens":20}}}).to_string());
        }
        assert_eq!(m.tokens, 200);
        m.line(r#"{"type":"result","usage":{"input_tokens":160,"output_tokens":40}}"#);
        assert_eq!(m.accounted(10), 200);
    }
    #[test]
    fn no_usage_is_labelled_estimate_and_text_storage_is_bounded() {
        let mut m = Meter::default(); m.line(&"a".repeat(100_000));
        assert!(!m.reported); assert_eq!(m.accounted(10), 25_010); assert_eq!(m.text.len(), 64 * 1024);
    }
}
