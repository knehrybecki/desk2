//! Translate local transcript records into the same events as the chat UI.
//! No commands, credentials or model calls are needed to replay a turn.
use super::{ChatEvent, OUTPUT_CHARS, clip};
use ChatEvent::*;
use serde_json::Value;
use std::collections::{HashSet, VecDeque};

#[derive(Default)]
pub(super) struct Stream {
    pub id: String,
    running: bool,
    last_text: String,
    paired: [Option<(String, bool)>; 2],
    seen: HashSet<String>,
    tools: HashSet<String>,
    results: HashSet<String>,
    queue: VecDeque<String>,
    patch: bool,
    usage: Option<ChatEvent>,
}

fn text(v: &Value) -> String {
    if let Some(items) = v.as_array() {
        return items.iter().filter_map(|b| b["text"].as_str().or_else(|| b.as_str()))
            .collect::<Vec<_>>().join("\n");
    }
    v.as_str().unwrap_or_default().into()
}

fn raw(v: &Value) -> String {
    v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())
}

fn cost(v: &Value) -> Option<String> {
    ["total_cost_usd", "cost_usd", "costUsd"].iter().find_map(|k| {
        let n = v[*k].as_number()?;
        Some(n.to_string())
    })
}

impl Stream {
    pub fn new(id: String) -> Self {
        Self { id, ..Default::default() }
    }

    fn start(&mut self, out: &mut Vec<ChatEvent>) {
        if !self.running {
            self.running = true;
            self.patch = false;
            self.last_text.clear();
            out.push(TurnStart);
        }
    }

    pub fn end(&mut self, interrupted: bool, out: &mut Vec<ChatEvent>) {
        if self.running {
            self.running = false;
            self.queue.clear();
            out.push(TurnEnd { session_id: Some(self.id.clone()), interrupted });
        }
    }

    fn prompt(&mut self, s: String, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        let s = crate::conversations::without_note(&s).to_string();
        if s.is_empty() { return; }
        self.end(false, out);
        if !echo(&s) { out.push(UserMessage { text: s }); }
        self.start(out);
    }

    fn answer(&mut self, s: String, out: &mut Vec<ChatEvent>) {
        if s.trim().is_empty() { return; }
        self.start(out);
        let sep = if self.last_text.is_empty() { "" } else { "\n\n" };
        out.push(TextDelta { text: format!("{sep}{s}") });
        self.last_text = s;
    }

    fn tool(&mut self, id: &str, name: &str, input: String, out: &mut Vec<ChatEvent>) {
        if id.is_empty() || name.is_empty() || !self.tools.insert(id.into()) { return; }
        self.start(out);
        self.patch |= name == "apply_patch";
        out.push(ToolCall { id: id.into(), name: name.into(), input, file_paths: Vec::new(), recorded_at: None });
    }

    fn result(&mut self, id: &str, ok: bool, output: String, out: &mut Vec<ChatEvent>) {
        if self.tools.contains(id) && self.results.insert(id.into()) {
            out.push(ToolResult { id: id.into(), ok, output: clip(&output, OUTPUT_CHARS), file_paths: Vec::new() });
        }
    }

    fn tokens(&mut self, v: &Value, out: &mut Vec<ChatEvent>) {
        let info = v.get("info").filter(|i| i.is_object()).unwrap_or(v);
        let counts = info.get("total_token_usage").or_else(|| info.get("last_token_usage"))
            .or_else(|| info.get("tokens")).or_else(|| info.get("usage")).unwrap_or(info);
        let usd = cost(v).or_else(|| cost(info)).or_else(|| cost(counts));
        let input = counts["input_tokens"].as_u64().or_else(|| counts["input"].as_u64());
        let output = counts["output_tokens"].as_u64().or_else(|| counts["output"].as_u64());
        if input.is_some() || output.is_some() {
            let last = &info["last_token_usage"];
            let used = last["total_tokens"].as_u64().or_else(|| counts["total"].as_u64())
                .or_else(|| last["input_tokens"].as_u64().map(|n| n.saturating_add(last["output_tokens"].as_u64().unwrap_or(0))));
            self.usage = Some(Usage {
                input_tokens: input.unwrap_or(0), output_tokens: output.unwrap_or(0),
                context_used: used.or(input), context_limit: info["model_context_window"].as_u64(), cost_usd: usd,
            });
        } else if let (Some(amount), Some(Usage { cost_usd, .. })) = (usd, &mut self.usage) {
            *cost_usd = Some(amount);
        } else {
            return;
        }
        if let Some(usage) = &self.usage { out.push(usage.clone()); }
    }

    pub fn line(&mut self, agent: &str, line: &str, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return };
        self.value(agent, &v, echo, out);
    }

    /// Gemini's `.json` session file holds every message in `messages`;
    /// records already shown are skipped by id.
    pub fn document(&mut self, agent: &str, text: &str, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        let Ok(v) = serde_json::from_str::<Value>(text) else { return };
        for record in v["messages"].as_array().map(Vec::as_slice).unwrap_or_default() {
            self.value(agent, record, echo, out);
        }
    }

    pub fn value(&mut self, agent: &str, v: &Value, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        match agent {
            "codex" => self.codex(&v, echo, out),
            "gemini" => self.gemini(&v, echo, out),
            "agy" | "antigravity" => self.agy(&v, echo, out),
            _ => {}
        }
    }

    fn codex(&mut self, v: &Value, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        let p = &v["payload"];
        let ev = v["type"] == "event_msg";
        if v["type"] == "compacted" { out.push(crate::chat::CompactionState::Done.into()); }
        if !ev && v["type"] != "response_item" { return; }
        let kind = p["type"].as_str().unwrap_or_default();
        let id = p["call_id"].as_str().unwrap_or_default();
        match (ev, kind) {
            (true, "task_started" | "turn_started") => {
                self.end(false, out);
                self.paired = [None, None];
            }
            (true, "user_message" | "agent_message") | (false, "message") => {
                let user = if ev { kind == "user_message" } else {
                    match p["role"].as_str() {
                        Some("user") => true, Some("assistant") => false, _ => return,
                    }
                };
                let s = text(if ev { &p["message"] } else { &p["content"] });
                let trimmed = s.trim();
                if trimmed.is_empty() || (user && !ev && ["<environment_context>", "# AGENTS.md instructions", "<permissions instructions>", "<turn_aborted>", "<collaboration_mode>", "<subagent_notification>"].iter().any(|tag| trimmed.starts_with(tag))) {
                    return;
                }
                // A rollout can contain both forms, in either order. Suppress
                // only the matching counterpart, never a repeated human prompt.
                let pair = &mut self.paired[user as usize];
                if pair.as_ref().is_some_and(|(prev, source)| *source != ev && prev == trimmed) {
                    *pair = None;
                    return;
                }
                *pair = Some((trimmed.to_owned(), ev));
                if user {
                    self.paired[0] = None;
                    self.prompt(s, echo, out);
                } else {
                    self.answer(s, out);
                }
            }
            (false, "function_call" | "custom_tool_call" | "local_shell_call") => {
                let name = p["name"].as_str().unwrap_or("shell");
                let input = p.get("arguments").or_else(|| p.get("input")).unwrap_or(&p["action"]);
                self.tool(id, name, raw(input), out);
            }
            (false, "function_call_output" | "custom_tool_call_output") => {
                let output = raw(&p["output"]);
                let value = serde_json::from_str::<Value>(&output).unwrap_or(Value::Null);
                let code = value["metadata"]["exit_code"].as_i64().or_else(|| value["exit_code"].as_i64())
                    .or_else(|| output.lines().find_map(|l| l.strip_prefix("Process exited with code ")?.parse().ok()));
                let ok = p["is_error"] != true && p["success"] != false && code.unwrap_or(0) == 0;
                self.result(id, ok, output, out);
            }
            (true, "exec_command_begin") => self.tool(id, "exec_command", p.to_string(), out),
            (true, "exec_command_end" | "patch_apply_end") => {
                let ok = p["success"] != false && p["exit_code"].as_i64().unwrap_or(0) == 0;
                self.result(id, ok, text(&p["aggregated_output"]), out);
            }
            (true, "turn_diff") if !self.patch => {
                if let Some(diff) = p["unified_diff"].as_str().filter(|d| !d.is_empty()) {
                    let key = format!("diff-{}", self.tools.len());
                    self.tool(&key, "apply_patch", diff.into(), out);
                    self.result(&key, true, String::new(), out);
                }
            }
            (true, "token_count") => self.tokens(p, out),
            (true, "task_complete" | "turn_complete" | "turn_completed") => {
                let last = text(&p["last_agent_message"]);
                if last != self.last_text { self.answer(last, out); }
                self.tokens(p, out);
                self.end(false, out);
            }
            (true, "turn_aborted" | "task_aborted") => self.end(true, out),
            _ => {}
        }
    }

    fn gemini(&mut self, v: &Value, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        let Some(id) = v["id"].as_str() else { return };
        let fresh = self.seen.insert(id.into());
        let mut content = text(&v["displayContent"]);
        if content.is_empty() { content = text(&v["content"]); }
        match v["type"].as_str() {
            Some("user") if fresh => self.prompt(content, echo, out),
            Some("gemini") => {
                // Appended records with the same id enrich a message with
                // tool calls/results and tokens. Never repeat the original text.
                if fresh { self.answer(content, out); }
                let calls = v["toolCalls"].as_array().map(Vec::as_slice).unwrap_or_default();
                for tool in calls {
                    let Some(key) = tool["id"].as_str() else { continue };
                    self.tool(key, tool["name"].as_str().unwrap_or("tool"), raw(&tool["args"]), out);
                    let status = tool["status"].as_str().unwrap_or_default();
                    if !tool["result"].is_null() || matches!(status, "success" | "error" | "cancelled") {
                        self.result(key, !matches!(status, "error" | "cancelled"), raw(&tool["result"]), out);
                    }
                }
                self.tokens(v, out);
                if calls.is_empty() { self.end(false, out); }
            }
            Some("error") if fresh => {
                out.push(Error { message: content });
                self.end(true, out);
            }
            _ => {}
        }
    }

    fn agy(&mut self, v: &Value, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        let Some(step) = v["step_index"].as_u64() else { return };
        if !self.seen.insert(step.to_string()) { return; }
        match v["type"].as_str() {
            Some("USER_INPUT") => self.prompt(text(&v["content"]), echo, out),
            Some("PLANNER_RESPONSE") => {
                self.answer(text(&v["content"]), out);
                let calls = v["tool_calls"].as_array().map(Vec::as_slice).unwrap_or_default();
                for (n, tool) in calls.iter().enumerate() {
                    let id = format!("{step}-{n}");
                    self.tool(&id, tool["name"].as_str().unwrap_or("tool"), raw(&tool["args"]), out);
                    self.queue.push_back(id);
                }
                self.tokens(v, out);
                if calls.is_empty() { self.end(false, out); }
            }
            Some("CANCELLED" | "CANCELED") => self.end(true, out),
            Some(_) => {
                if let Some(id) = self.queue.pop_front() {
                    let ok = v["status"] != "ERROR" && v["error"].is_null();
                    self.result(&id, ok, text(if ok { &v["content"] } else { &v["error"] }), out);
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn run(agent: &str, lines: &[Value]) -> Vec<ChatEvent> {
        let mut s = Stream::new("t1".into());
        let mut out = Vec::new();
        for l in lines {
            s.line(agent, &l.to_string(), &mut |_| false, &mut out);
        }
        out
    }

    #[test]
    fn codex_rollout_shows_prompt_and_answer_once() {
        let ev = run("codex", &[
            json!({"type":"session_meta","payload":{"id":"x"}}),
            json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>cwd</environment_context>"}]}}),
            json!({"type":"event_msg","payload":{"type":"user_message","message":"hello"}}),
            json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"hello"}]}}),
            json!({"type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{\"cmd\":\"ls\"}","call_id":"c1"}}),
            json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"c1","output":"Process exited with code 1\nnope"}}),
            json!({"type":"event_msg","payload":{"type":"agent_message","message":"hi"}}),
            json!({"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hi"}]}}),
            json!({"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":10,"output_tokens":3}}}}),
            json!({"type":"compacted","payload":{"message":"a summary for the model","replacement_history":[]}}),
            json!({"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"hi"}}),
        ]);
        assert!(matches!(ev.as_slice(), [
            UserMessage { text }, TurnStart, ToolCall { id, .. }, ToolResult { ok: false, .. },
            TextDelta { text: answer }, Usage { input_tokens: 10, output_tokens: 3, .. },
            Compaction { state: crate::chat::CompactionState::Done, .. }, TurnEnd { interrupted: false, .. },
        ] if text == "hello" && id == "c1" && answer == "hi"), "{ev:?}");
    }

    #[test]
    fn a_message_sent_from_the_chat_is_not_shown_twice() {
        let mut s = Stream::new("t1".into());
        let mut out = Vec::new();
        let line = json!({"type":"event_msg","payload":{"type":"user_message","message":"from chat"}}).to_string();
        s.line("codex", &line, &mut |t| t == "from chat", &mut out);
        assert!(!out.iter().any(|e| matches!(e, UserMessage { .. })), "{out:?}");
        assert!(matches!(out.as_slice(), [TurnStart]));
    }

    #[test]
    fn gemini_document_is_replayed_once_per_message() {
        let mut s = Stream::new("g".into());
        let doc = json!({"sessionId":"g","messages":[
            {"id":"1","type":"user","content":"hej"},
            {"id":"2","type":"gemini","content":"cześć"}
        ]}).to_string();
        let (mut a, mut b) = (Vec::new(), Vec::new());
        s.document("gemini", &doc, &mut |_| false, &mut a);
        s.document("gemini", &doc, &mut |_| false, &mut b);
        assert!(matches!(a.as_slice(), [UserMessage { .. }, TurnStart, TextDelta { .. }, TurnEnd { .. }]), "{a:?}");
        assert!(b.is_empty(), "{b:?}");
    }
}
