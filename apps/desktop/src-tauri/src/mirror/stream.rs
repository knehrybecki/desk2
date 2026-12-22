//! Translate local transcript records into the same events as the chat UI.
//! No commands, credentials or model calls are needed to replay a turn.
use super::ChatEvent;
use crate::chat::changes::{self, FileChange};
use crate::chat::{PlanStep, mcp_name, short, web_step};
use ChatEvent::*;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};

#[derive(Default)]
pub(super) struct Stream {
    pub id: String,
    running: bool,
    last_text: String,
    paired: [Option<(String, bool)>; 2],
    seen: HashSet<String>,
    tools: HashSet<String>,
    results: HashSet<String>,
    /// Changes of files that wait for the answer of their tool: its name and input.
    asked: HashMap<String, (String, Value)>,
    queue: VecDeque<String>,
    patch: bool,
    /// Codex keeps every message and step as an item here, with its time and changes. What the model called is then
    /// only the script that ran these steps.
    items: bool,
    usage: Option<ChatEvent>,
}

fn text(v: &Value) -> String {
    if let Some(items) = v.as_array() {
        return items.iter().filter_map(|b| b["text"].as_str().or_else(|| b.as_str()))
            .collect::<Vec<_>>().join("\n");
    }
    v.as_str().unwrap_or_default().into()
}

/// A value, or the one written as JSON in a string.
fn parsed(v: &Value) -> Value {
    v.as_str().and_then(|text| serde_json::from_str(text).ok()).unwrap_or_else(|| v.clone())
}

fn cost(v: &Value) -> Option<String> {
    ["total_cost_usd", "cost_usd", "costUsd"].iter().find_map(|k| {
        let n = v[*k].as_number()?;
        Some(n.to_string())
    })
}

fn number(v: &Value) -> Option<u64> {
    v.as_u64()
}

/// The arguments of Antigravity's tools. Its shorter transcript writes each as JSON again, and the lists are strings
/// in the whole one too when the model wrote them so.
fn arguments(args: &Value) -> Value {
    let Some(fields) = args.as_object() else { return args.clone() };
    Value::Object(fields.iter().map(|(key, value)| {
        let packed = value.as_str().is_some_and(|text| text.starts_with('"')) || matches!(key.as_str(), "Edits" | "steps" | "Arguments");
        (key.clone(), if packed { parsed(value) } else { value.clone() })
    }).collect())
}

/// An answer of Antigravity's tool, and how long it took: the times stand before it, and how a command ended.
fn noted(text: &str) -> (&str, Option<u64>) {
    let (mut rest, mut times) = (text.trim_start(), Vec::new());
    while let Some(line) = ["Created At: ", "Completed At: "].iter().find_map(|label| rest.strip_prefix(label)) {
        let (time, after) = line.split_once('\n').unwrap_or((line, ""));
        times.extend(chrono::DateTime::parse_from_rfc3339(time.trim()));
        rest = after.trim_start();
    }
    let took = times.first().zip(times.get(1)).and_then(|(from, to)| u64::try_from((*to - *from).num_milliseconds()).ok());
    let said = match rest.split_once("Command output:\n") {
        Some((notes, output)) if notes.contains("Command exited with code ") => output,
        _ if rest.starts_with("Command exited with code ") && rest.trim_end().ends_with("No output from the command.") => "",
        _ => rest,
    };
    (said, took.filter(|ms| *ms > 0))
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
            self.asked.clear();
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

    /// Most agents keep their thoughts to themselves: then this only marks when they ended.
    fn thought(&mut self, text: String, out: &mut Vec<ChatEvent>) {
        self.start(out);
        out.extend(ChatEvent::thought(text));
    }

    fn plan(&mut self, steps: &Value, out: &mut Vec<ChatEvent>) {
        self.start(out);
        out.push(Plan { steps: PlanStep::list(steps) });
    }

    fn tool(&mut self, id: &str, name: &str, input: &Value, out: &mut Vec<ChatEvent>) {
        if id.is_empty() || name.is_empty() || !self.tools.insert(id.into()) { return; }
        self.start(out);
        self.patch |= name == "apply_patch";
        let input = if input.as_str().is_some_and(|text| text.starts_with('{')) { parsed(input) } else { input.clone() };
        out.push(ToolCall {
            id: id.into(),
            name: name.into(),
            input: short::input(&input),
            file_paths: crate::file_panel::tool_paths(name, &input),
            recorded_at: None,
            parent: None,
            changes: changes::asked(name, &input, ""),
        });
        self.asked.insert(id.into(), (name.into(), input));
    }

    fn result(&mut self, id: &str, ok: bool, output: &str, ms: Option<u64>, out: &mut Vec<ChatEvent>) {
        let changes = self.asked.remove(id).map(|(name, input)| changes::asked(&name, &input, output)).unwrap_or_default();
        self.told(id, ok, output, changes, ms, out);
    }

    /// The answer of a tool that says itself what it changed.
    fn told(&mut self, id: &str, ok: bool, output: &str, changes: Vec<FileChange>, ms: Option<u64>, out: &mut Vec<ChatEvent>) {
        self.asked.remove(id);
        if self.tools.contains(id) && self.results.insert(id.into()) {
            let changes = if ok { changes } else { Vec::new() };
            out.push(ToolResult { id: id.into(), ok, output: short::output(output), file_paths: Vec::new(), changes, ms });
        }
    }

    fn tokens(&mut self, v: &Value, out: &mut Vec<ChatEvent>) {
        let info = v.get("info").filter(|i| i.is_object()).unwrap_or(v);
        let counts = info.get("total_token_usage").or_else(|| info.get("last_token_usage"))
            .or_else(|| info.get("tokens")).or_else(|| info.get("usage")).unwrap_or(info);
        let usd = cost(v).or_else(|| cost(info)).or_else(|| cost(counts));
        let input = number(&counts["input_tokens"]).or_else(|| number(&counts["input"]));
        let output = number(&counts["output_tokens"]).or_else(|| number(&counts["output"]));
        if input.is_some() || output.is_some() {
            let last = &info["last_token_usage"];
            let used = number(&last["total_tokens"]).or_else(|| number(&counts["total"]))
                .or_else(|| number(&last["input_tokens"]).map(|n| n.saturating_add(number(&last["output_tokens"]).unwrap_or(0))));
            self.usage = Some(Usage {
                input_tokens: input.unwrap_or(0), output_tokens: output.unwrap_or(0),
                context_used: used.or(input), context_limit: number(&info["model_context_window"]), cost_usd: usd,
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
            "codex" => self.codex(v, echo, out),
            "gemini" => self.gemini(v, echo, out),
            "agy" | "antigravity" => self.agy(v, echo, out),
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
            (true, "item_completed") => self.codex_item(p, out),
            (false, "message") if self.items && p["role"] == "assistant" => {}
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
                if name == "update_plan" {
                    self.plan(&parsed(input)["plan"], out);
                } else if !self.items {
                    self.tool(id, name, input, out);
                }
            }
            (false, "function_call_output" | "custom_tool_call_output") => {
                let output = p["output"].as_str().map_or_else(|| p["output"].to_string(), str::to_owned);
                let value = serde_json::from_str::<Value>(&output).unwrap_or(Value::Null);
                let code = value["metadata"]["exit_code"].as_i64().or_else(|| value["exit_code"].as_i64())
                    .or_else(|| output.lines().find_map(|l| l.strip_prefix("Process exited with code ")?.parse().ok()));
                let ok = p["is_error"] != true && p["success"] != false && code.unwrap_or(0) == 0;
                self.result(id, ok, &output, None, out);
            }
            (true, "exec_command_begin") => self.tool(id, "exec_command", p, out),
            (true, "exec_command_end" | "patch_apply_end") => {
                let ok = p["success"] != false && p["exit_code"].as_i64().unwrap_or(0) == 0;
                self.result(id, ok, &text(&p["aggregated_output"]), None, out);
            }
            (true, "turn_diff") if !self.patch && !self.items => {
                if let Some(diff) = p["unified_diff"].as_str().filter(|d| !d.is_empty()) {
                    let key = format!("diff-{}", self.tools.len());
                    self.tool(&key, "apply_patch", &p["unified_diff"], out);
                    self.told(&key, true, "", changes::patch(diff), None, out);
                }
            }
            (true, "token_count") => self.tokens(p, out),
            (true, "task_complete" | "turn_complete" | "turn_completed") => {
                let last = text(&p["last_agent_message"]);
                if !self.items && last != self.last_text { self.answer(last, out); }
                self.tokens(p, out);
                self.end(false, out);
            }
            (true, "turn_aborted" | "task_aborted") => self.end(true, out),
            _ => {}
        }
    }

    /// One finished message or step of Codex.
    fn codex_item(&mut self, p: &Value, out: &mut Vec<ChatEvent>) {
        let item = &p["item"];
        let kind = item["type"].as_str().unwrap_or_default();
        // An older rollout has as items only what it keeps in no other form, never these.
        self.items |= matches!(kind, "UserMessage" | "AgentMessage" | "Reasoning");
        if !self.items { return; }
        let changes = changes::codex(&item["changes"]);
        let (name, input, output) = match (kind, item["kind"].as_str()) {
            ("AgentMessage", _) => return self.answer(text(&item["content"]), out),
            ("Reasoning", _) => {
                let parts = item["summary_text"].as_array().map(Vec::as_slice).unwrap_or_default();
                return self.thought(parts.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n\n"), out);
            }
            ("CommandExecution", _) => {
                // ["/bin/zsh", "-lc", "pnpm test"]
                let words: Vec<_> = item["command"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                let command = match words.as_slice() {
                    [_, flag, command] if flag.starts_with('-') && flag.ends_with('c') => command.to_string(),
                    _ => words.join(" "),
                };
                ("commandExecution".to_owned(), json!(command), text(&item["aggregated_output"]))
            }
            ("FileChange", _) => ("fileChange".to_owned(), changes::names(&changes), String::new()),
            ("McpToolCall", _) => {
                let said = item.pointer("/error/message").or_else(|| item.pointer("/result/content")).unwrap_or(&item["result"]);
                (mcp_name(item), item["arguments"].clone(), short::text(said))
            }
            ("DynamicToolCall", _) => (text(&item["tool"]), item["arguments"].clone(), short::text(&item["content_items"])),
            ("CollabAgentToolCall", _) => (text(&item["tool"]), json!({"prompt": item["prompt"]}), String::new()),
            ("WebSearch", _) | ("Extension", Some("web.search")) => ("webSearch".to_owned(), web_step(item), String::new()),
            ("ImageView", _) => ("view_image".to_owned(), json!({"path": item["path"]}), String::new()),
            ("ImageGeneration", _) | ("Extension", Some("image_gen.generation")) => {
                let field = |a: &str, b: &str| item.get(a).unwrap_or(&item[b]).clone();
                let path = field("savedPath", "saved_path");
                ("image_generation".to_owned(), json!({"prompt": field("revisedPrompt", "revised_prompt"), "path": path}), text(&path))
            }
            _ => return,
        };
        let id = item["id"].as_str().unwrap_or_default();
        let ok = !matches!(item["status"].as_str(), Some("failed" | "declined" | "cancelled"))
            && item["exit_code"].as_i64().unwrap_or(0) == 0
            && item["success"] != false
            && item.pointer("/result/isError") != Some(&json!(true));
        let took = &item["duration"];
        let ms = number(&took["secs"]).map(|secs| secs * 1000 + number(&took["nanos"]).unwrap_or(0) / 1_000_000);
        self.tool(id, &name, &input, out);
        self.told(id, ok, &output, changes, ms, out);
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
                    self.tool(key, tool["name"].as_str().unwrap_or("tool"), &tool["args"], out);
                    let status = tool["status"].as_str().unwrap_or_default();
                    if !tool["result"].is_null() || matches!(status, "success" | "error" | "cancelled") {
                        let said = tool.pointer("/result/0/functionResponse/response/output").unwrap_or(&tool["result"]);
                        self.result(key, !matches!(status, "error" | "cancelled"), &short::text(said), None, out);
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
                let thought = text(&v["thinking"]);
                if !thought.trim().is_empty() { self.thought(thought, out); }
                self.answer(text(&v["content"]), out);
                let calls = v["tool_calls"].as_array().map(Vec::as_slice).unwrap_or_default();
                for (n, tool) in calls.iter().enumerate() {
                    let id = format!("{step}-{n}");
                    let args = arguments(&tool["args"]);
                    match tool["name"].as_str().unwrap_or("tool") {
                        "update_steps" => self.plan(&args["steps"], out),
                        "call_mcp_tool" => {
                            let name = mcp_name(&json!({"server": args["ServerName"], "tool": args["ToolName"]}));
                            self.tool(&id, &name, &args["Arguments"], out);
                        }
                        name => self.tool(&id, name, &args, out),
                    }
                    self.queue.push_back(id);
                }
                self.tokens(v, out);
                if calls.is_empty() { self.end(v["status"] == "CANCELED", out); }
            }
            Some("CANCELLED" | "CANCELED") => self.end(true, out),
            // Notes for the model, not the answer of a tool.
            Some("SYSTEM_MESSAGE" | "CHECKPOINT" | "ERROR_MESSAGE") | None => {}
            Some(_) => {
                if let Some(id) = self.queue.pop_front() {
                    let ok = !matches!(v["status"].as_str(), Some("ERROR" | "INVALID" | "CANCELED"))
                        && v["error"].is_null() && v["exit_code"].as_i64().unwrap_or(0) == 0;
                    let content = text(if v["error"].is_null() { &v["content"] } else { &v["error"] });
                    let (said, ms) = noted(&content);
                    self.result(&id, ok, said, ms, out);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::{StepStatus, changes::ChangeKind};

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
            UserMessage { text }, TurnStart, ToolCall { id, input, .. }, ToolResult { ok: false, .. },
            TextDelta { text: answer }, Usage { input_tokens: 10, output_tokens: 3, .. },
            Compaction { state: crate::chat::CompactionState::Done, .. }, TurnEnd { interrupted: false, .. },
        ] if text == "hello" && id == "c1" && answer == "hi" && input == r#"{"cmd":"ls"}"#), "{ev:?}");
    }

    /// Since 0.177 a rollout holds each step twice: what the model called, a script, and what came of it, an item.
    #[test]
    fn codex_items_are_the_steps_and_the_scripts_around_them_are_not() {
        let item = |item: Value| json!({"type":"event_msg","payload":{"type":"item_completed","thread_id":"t1","turn_id":"1","item":item,"started_at_ms":1000,"completed_at_ms":4100}});
        let ev = run("codex", &[
            json!({"type":"event_msg","payload":{"type":"task_started"}}),
            json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"fix the queue"}]}}),
            item(json!({"type":"UserMessage","id":"u","content":[{"type":"text","text":"fix the queue"}]})),
            item(json!({"type":"Reasoning","id":"rs_1","summary_text":[],"raw_content":[]})),
            json!({"type":"response_item","payload":{"type":"function_call","name":"update_plan","call_id":"p","arguments":"{\"plan\":[{\"step\":\"Read\",\"status\":\"completed\"},{\"step\":\"Fix\",\"status\":\"in_progress\"}]}"}}),
            json!({"type":"response_item","payload":{"type":"custom_tool_call","name":"exec","call_id":"c1","input":"await tools.exec_command({cmd: 'pnpm test'})"}}),
            item(json!({"type":"CommandExecution","id":"exec-1","command":["/bin/zsh","-lc","pnpm test"],"cwd":"/app","status":"failed","aggregated_output":"1 failed","exit_code":1,"duration":{"secs":3,"nanos":100_000_000}})),
            item(json!({"type":"FileChange","id":"exec-2","status":"completed","changes":{"/app/queue.ts":{"type":"update","unified_diff":"@@ -1 +1 @@\n-a\n+b\n","move_path":null}}})),
            item(json!({"type":"McpToolCall","id":"exec-3","server":"desk","tool":"browser","arguments":{"action":"look"},"status":"completed","result":{"content":[{"type":"text","text":"a page"}],"isError":false},"duration":{"secs":0,"nanos":5_000_000}})),
            item(json!({"type":"Extension","id":"ws_1","kind":"web.search","query":"","action":{"type":"openPage","url":"https://example.com"},"results":null})),
            json!({"type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"c1","output":"1 failed"}}),
            // A message sent in the middle of the work has no other record.
            item(json!({"type":"AgentMessage","id":"msg_1","content":[{"type":"Text","text":"One test failed."}],"phase":"commentary"})),
            item(json!({"type":"AgentMessage","id":"msg_2","content":[{"type":"Text","text":"Done."}],"phase":"final_answer"})),
            json!({"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Done. [cite]"}]}}),
            json!({"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Done. [cite]"}}),
        ]);
        let [UserMessage { .. }, TurnStart, ThinkingDelta { text: thought }, Plan { steps },
            ToolCall { name: command, input, .. }, ToolResult { ok: false, output, ms: Some(3100), .. },
            ToolCall { name: change, file_paths, .. }, ToolResult { ok: true, changes, output: nothing, .. },
            ToolCall { name: tool, .. }, ToolResult { output: page, ms: Some(5), .. },
            ToolCall { name: search, input: address, .. }, ToolResult { .. },
            TextDelta { text: first }, TextDelta { text: second }, TurnEnd { interrupted: false, .. }] = ev.as_slice() else { panic!("{ev:?}") };
        assert_eq!((thought.as_str(), steps[1].text.as_str(), steps[1].status), ("", "Fix", StepStatus::Running));
        assert_eq!((command.as_str(), input.as_str(), output.as_str()), ("commandExecution", "pnpm test", "1 failed"));
        assert_eq!((change.as_str(), file_paths.as_slice(), nothing.as_str()), ("fileChange", ["/app/queue.ts".to_owned()].as_slice(), ""));
        assert_eq!((changes[0].kind, changes[0].added, changes[0].hunks[0].old), (ChangeKind::Update, 1, 1));
        assert_eq!((tool.as_str(), page.as_str()), ("mcp__desk__browser", "a page"));
        assert_eq!((search.as_str(), address.as_str()), ("webSearch", r#"{"url":"https://example.com"}"#));
        assert_eq!((first.as_str(), second.as_str()), ("One test failed.", "\n\nDone."));
    }

    /// An older rollout keeps only a plan as an item: its calls are still the steps.
    #[test]
    fn a_plan_item_does_not_hide_the_calls_of_an_older_rollout() {
        let ev = run("codex", &[
            json!({"type":"event_msg","payload":{"type":"user_message","message":"hello"}}),
            json!({"type":"event_msg","payload":{"type":"item_completed","item":{"type":"Plan","id":"p","text":"1. Look"}}}),
            json!({"type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","call_id":"c1","input":"*** Begin Patch\n*** Update File: a.ts\n@@\n-a\n+b\n*** End Patch"}}),
            json!({"type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"c1","output":"{\"output\":\"Success\",\"metadata\":{\"exit_code\":0}}"}}),
            json!({"type":"event_msg","payload":{"type":"turn_diff","unified_diff":"diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n"}}),
        ]);
        assert!(matches!(ev.as_slice(), [UserMessage { .. }, TurnStart, ToolCall { file_paths, .. }, ToolResult { ok: true, changes, .. }]
            if file_paths == &["a.ts"] && changes[0].path == "a.ts" && changes[0].added == 1), "{ev:?}");
        let ev = run("codex", &[json!({"type":"event_msg","payload":{"type":"turn_diff","unified_diff":"diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -7 +7 @@\n-a\n+b\n"}})]);
        assert!(matches!(ev.as_slice(), [TurnStart, ToolCall { .. }, ToolResult { changes, .. }] if changes[0].hunks[0].old == 7), "{ev:?}");
    }

    #[test]
    fn antigravity_tells_its_changes_times_and_plan() {
        let answer = |step: u32, rest: Value| {
            let mut line = json!({"step_index":step,"type":"GENERIC","source":"MODEL","status":"DONE"});
            line.as_object_mut().unwrap().extend(rest.as_object().unwrap().clone());
            line
        };
        let times = "Created At: 2026-12-21T22:30:09+01:00\nCompleted At: 2026-12-21T22:30:12+01:00\n";
        let ev = run("agy", &[
            json!({"step_index":0,"type":"USER_INPUT","content":"fix it"}),
            json!({"step_index":1,"type":"PLANNER_RESPONSE","thinking":"First the plan.","content":"","tool_calls":[
                {"name":"update_steps","args":{"steps":"[{\"title\":\"Fix\",\"status\":\"in_progress\"},{\"title\":\"Test\",\"status\":\"pending\"}]"}},
                // The shorter transcript writes every argument as JSON.
                {"name":"edit_file","args":{"Path":"\"/app/a.ts\"","Target":"\"a\"","Replacement":"\"b\""}},
                {"name":"run_command","args":{"CommandLine":"pnpm test","toolSummary":"Tests"}},
                {"name":"call_mcp_tool","args":{"ServerName":"desk","ToolName":"browser","Arguments":{"action":"look"}}}
            ]}),
            answer(2, json!({"content":format!("{times}OK")})),
            json!({"step_index":3,"type":"SYSTEM_MESSAGE","content":"a note for the model"}),
            answer(4, json!({"content":format!("{times}Made 1 replacement in /app/a.ts starting at line 12 (+1/-1 lines).")})),
            answer(5, json!({"exit_code":1,"content":format!("{times}Command exited with code 1.\nCommand output:\n1 failed\n")})),
            answer(6, json!({"status":"ERROR","error":"server not found","content":"Encountered error"})),
            json!({"step_index":7,"type":"PLANNER_RESPONSE","content":"Done.","status":"DONE"}),
        ]);
        let [UserMessage { .. }, TurnStart, ThinkingDelta { text: thought }, ThinkingDelta { .. }, Plan { steps },
            ToolCall { file_paths, .. }, ToolCall { input: command, .. }, ToolCall { name: tool, .. },
            ToolResult { ok: true, changes, .. }, ToolResult { ok: false, output, ms: Some(3000), .. }, ToolResult { ok: false, output: error, .. },
            TextDelta { text }, TurnEnd { interrupted: false, .. }] = ev.as_slice() else { panic!("{ev:?}") };
        assert_eq!((thought.as_str(), steps[0].text.as_str(), steps[0].status), ("First the plan.", "Fix", StepStatus::Running));
        assert_eq!((file_paths.as_slice(), changes[0].hunks[0].new, changes[0].hunks[0].lines.join("|")), (["/app/a.ts".to_owned()].as_slice(), 12, "-a|+b".to_owned()));
        assert!(command.contains("pnpm test") && tool == "mcp__desk__browser");
        assert_eq!((output.as_str(), error.as_str(), text.as_str()), ("1 failed\n", "server not found", "Done."));
        assert_eq!(noted("Command exited with code 0.\nNo output from the command."), ("", None));
        assert_eq!(noted("plain"), ("plain", None));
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
