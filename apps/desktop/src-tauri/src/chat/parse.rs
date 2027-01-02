//! JSONL decoding with no process or webview dependencies. Carry only the state
//! needed to pair tool ids, permissions and snapshots within this turn.

use super::short::{self, clip};
use super::{Agent, ChatEvent, CompactionState, changes};
use crate::brake::consent::Consents;
use crate::brake::hook::{self, Mode};
use crate::brake::{Hit, Stop};
use ChatEvent::*;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::time::Instant;

#[derive(Default)]
pub(super) struct Turn {
    pub session_id: Option<String>,
    pub pending: HashMap<String, Request>,
    pub done: bool,
    /// The newest message the agent has read in it is one that the owner wrote. A turn that a report of Desk, a round of
    /// persistent mode or a command in the background began is none, and neither is one nobody is sure about.
    pub owner: bool,
    agents: HashMap<String, String>,
    threads: HashMap<String, String>,
    calls: HashSet<String>,
    /// Changes of files that wait for the answer of their tool: its name and input.
    asked: HashMap<String, (String, Value)>,
    snapshots: HashMap<String, String>,
    partial_text: String,
    partial_thinking: String,
    thinking: bool,
    sent_text: bool,
    context_used: Option<u64>,
    context_limit: Option<u64>,
    /// What Claude's last model call read, its cache included. The total in `result` leaves the cache out: "4 tokens".
    last_input: Option<u64>,
    /// The model of the conversation itself.
    model: Option<String>,
    /// Session the CLI announced in its `init` frame; the only one quota frames may belong to.
    quota_session: Option<String>,
    quota_conflict: bool,
    quota_sent: bool,
}

impl Turn {
    pub fn new(session_id: Option<String>) -> Self {
        Self {
            session_id,
            ..Self::default()
        }
    }

    /// What outlives an answer: the agents that Claude left working in the background, and their steps.
    pub fn rest(self) -> Self {
        Self { session_id: self.session_id, agents: self.agents, asked: self.asked, model: self.model, ..Self::default() }
    }

    fn finish(&mut self, out: &mut Vec<ChatEvent>) {
        self.done = true;
        out.push(TurnEnd {
            session_id: self.session_id.clone(),
            interrupted: false,
        });
    }

    fn start_agent(&mut self, id: &str, agent: &str, out: &mut Vec<ChatEvent>) {
        self.agents.insert(id.into(), agent.into());
        out.push(SubagentStart {
            parent_tool_id: id.into(),
            agent: agent.into(),
        });
    }

    fn end_agent(&mut self, id: &str, out: &mut Vec<ChatEvent>) {
        if let Some(agent) = self.agents.remove(id) {
            out.push(SubagentEnd {
                parent_tool_id: id.into(),
                agent,
            });
        }
    }

    fn usage(&mut self, usage: &Value, out: &mut Vec<ChatEvent>) {
        let input_tokens = self.last_input.unwrap_or_else(|| number(usage, "input_tokens"));
        let output_tokens = number(usage, "output_tokens");
        self.context_used = usage["context_used"].as_u64().or(self.context_used);
        self.context_limit = usage["context_limit"]
            .as_u64()
            .or_else(|| usage["model_context_window"].as_u64())
            .or_else(|| usage["context_window"].as_u64())
            .or(self.context_limit);
        out.push(Usage {
            input_tokens,
            output_tokens,
            context_used: self.context_used,
            context_limit: self.context_limit,
            cost_usd: None,
        });
    }
}

/// Consume a line and return the new state and its events. The caller emits
/// turn_start on send, before either CLI can report a startup failure.
pub(super) fn line(agent: Agent, mut turn: Turn, line: &str) -> (Turn, Vec<ChatEvent>) {
    let mut out = Vec::new();
    if !turn.done
        && let Ok(v) = serde_json::from_str::<Value>(line)
    {
        match agent {
            Agent::Claude => claude(&mut turn, &v, &mut out),
            Agent::Codex => codex(&mut turn, &v, &mut out),
            Agent::Gemini | Agent::Opencode | Agent::Acp => unreachable!("ACP uses RPC"),
        }
    }
    (turn, out)
}

fn field<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}

fn number(v: &Value, key: &str) -> u64 {
    v[key].as_u64().unwrap_or_default()
}

fn blocks(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn error(v: &Value) -> ChatEvent {
    let message = v
        .pointer("/error/message")
        .or_else(|| v.get("message"))
        .or_else(|| v.get("errors"))
        .or_else(|| v.get("result"))
        .unwrap_or(&v["error"]);
    let message = match message {
        Value::Array(errors) => errors.iter().map(short::text).collect::<Vec<_>>().join("\n"),
        Value::Null => "Agent error".into(),
        _ => short::text(message),
    };
    Error { message: clip(&message, 500) }
}

pub(super) struct Request {
    input: Value,
    tool: String,
    suggestions: Vec<Value>,
    /// What the safety brake stopped in it: only the person lets it go on, and only this once.
    braked: Vec<Hit>,
}

fn is_question_tool(tool: &str) -> bool {
    tool.eq_ignore_ascii_case("AskUserQuestion")
        || tool.eq_ignore_ascii_case("ask_user")
        || tool.eq_ignore_ascii_case("request_user_input")
        || tool.eq_ignore_ascii_case("ask_question")
}

/// Desk MCP tools that enforce their own owner approval inside Desk's local MCP server
/// (`handoff_conversation` and `check_changed`), plus the read-only workflow guide and draft card
/// (which start nothing — the owner clicks on the card), and a proposal for the memory of the project (nobody gets it
/// before the owner saves it). For an active swarm member (`in_swarm`),
/// `workflow_report` is included so it can hand work in without a CLI prompt.
/// `workflow_start` is deliberately excluded so starting a swarm stays with the owner.
pub(super) fn is_desk_gated_tool(tool: &str, in_swarm: bool) -> bool {
    matches!(
        tool,
        "mcp__desk__handoff_conversation"
            | "mcp__desk__propose_memory"
            | "mcp__desk__check_changed"
            | "mcp__desk__workflow_guide"
            | "mcp__desk__workflow_draft"
    ) || (in_swarm && tool == "mcp__desk__workflow_report")
}

impl Turn {
    /// Steps of the browser beside the chat that only look at the open page go without a question.
    pub fn allow_looking(&mut self, events: &mut Vec<ChatEvent>) -> Option<String> {
        let looking = events.iter().position(|event| {
            matches!(event, PermissionRequest { tool, summary, .. } if tool == crate::browser_tool::CLI_NAME
                && serde_json::from_str(summary).is_ok_and(|input| crate::browser_tool::only_looks(&input)))
        })?;
        let PermissionRequest { id, .. } = events.remove(looking) else { return None };
        Some(self.pending.remove(&id)?.response(&id, true, false))
    }

    /// Desk MCP tools that enforce their own owner approval inside Desk's local MCP server
    /// (`handoff_conversation` and `check_changed`) do not need a duplicate Claude CLI prompt
    /// when Desk's own MCP server is attached to this process. Neither do the guide of workflows and a draft:
    /// they start nothing, the owner sees the plan on a card and clicks there.
    /// For an active swarm member (`in_swarm`), `workflow_report` also skips the CLI prompt so it can hand work in.
    pub fn allow_desk_gated(&mut self, events: &mut Vec<ChatEvent>, in_swarm: bool) -> Option<String> {
        let idx = events.iter().position(|event| {
            matches!(
                event,
                PermissionRequest { tool, brake, .. }
                    if brake.is_empty() && is_desk_gated_tool(tool.as_str(), in_swarm)
            )
        })?;
        let PermissionRequest { id, .. } = events.remove(idx) else { return None };
        Some(self.pending.remove(&id)?.response(&id, true, false))
    }

    /// The safety brake looks at every question once more here: hooks can be switched off in the settings of Claude.
    /// `nobody`: why no person can answer now. Gives the refusal for what an agent has to do another way or leave undone,
    /// and what stays undone.
    /// What the person has already allowed goes on like an ordinary command.
    pub fn brake(&mut self, events: &mut Vec<ChatEvent>, folder: &std::path::Path, nobody: Option<Mode>, consents: &mut Consents) -> Option<(String, Vec<Hit>)> {
        for at in 0..events.len() {
            let PermissionRequest { id, tool, summary, always_rule, brake, .. } = &mut events[at] else { continue };
            if is_question_tool(tool) {
                continue;
            }
            let place = hook::place(&crate::env::runtime_dir(&crate::env::support_dir()), folder, folder);
            let (told, own) = (std::mem::take(brake), crate::brake::check(tool, &serde_json::from_str(summary).unwrap_or_default(), &place));
            // The hook knows the folder the agent works in now, but a hook of the project can write the same words. So a
            // consent has to cover what both of them see.
            let both = !told.is_empty() && matches!(own, Some(Stop::Ask(_)));
            let stop = match own {
                Some(Stop::Ask(mut hits)) => {
                    hits.extend(told.into_iter().filter(|hit| !hits.contains(hit)).collect::<Vec<_>>());
                    Some(Stop::Ask(hits))
                }
                None if !told.is_empty() => Some(Stop::Ask(told)),
                own => own,
            };
            let (why, hits) = match (stop, nobody) {
                (None, _) => continue,
                (Some(Stop::Refuse(why)), _) => (why, Vec::new()),
                (Some(Stop::Ask(hits)), _) if both && consents.cover(&hits, Instant::now()) => continue,
                (Some(Stop::Ask(hits)), Some(mode)) => (hook::refused(&hits, mode, true), hits),
                (Some(Stop::Ask(hits)), None) => {
                    if let Some(request) = self.pending.get_mut(id) {
                        request.braked = hits.clone();
                    }
                    (*brake, *always_rule) = (hits, None);
                    continue;
                }
            };
            let refusal = self.pending.remove(id)?.refused(id, &why);
            events.remove(at);
            return Some((refusal, hits));
        }
        None
    }

    /// Refuses what still waits with the safety brake: the requests, the lines for the agent, and what stays undone.
    pub fn refuse_braked(&mut self) -> Vec<(String, String, Vec<Hit>)> {
        let waiting: Vec<String> = self.pending.iter().filter(|(_, r)| !r.braked.is_empty()).map(|(id, _)| id.clone()).collect();
        waiting
            .into_iter()
            .filter_map(|id| {
                let mut request = self.pending.remove(&id)?;
                let hits = std::mem::take(&mut request.braked);
                let line = request.refused(&id, &hook::refused(&hits, Mode::Chat, true));
                Some((id, line, hits))
            })
            .collect()
    }

    /// In YOLO mode, any Claude tool permission prompt is approved without interrupting, except questions to the person and
    /// what the safety brake stopped.
    pub fn allow_yolo(&mut self, events: &mut Vec<ChatEvent>) -> Option<String> {
        let idx = events.iter().position(|event| {
            matches!(event, PermissionRequest { tool, brake, .. } if !is_question_tool(tool) && brake.is_empty())
        })?;
        let PermissionRequest { id, .. } = events.remove(idx) else { return None };
        Some(self.pending.remove(&id)?.response(&id, true, false))
    }
}

/// The "always" rules the CLI suggested for `tool` that name a scope
/// (`ruleContent`). A rule naming only the tool would allow every use of it:
/// that is offered for Desk's own browser alone, which has nothing narrower.
fn scoped_rules(suggestions: &[Value], tool: &str) -> Vec<Value> {
    let whole = tool == crate::browser_tool::CLI_NAME;
    let mut rules = Vec::new();
    for update in suggestions {
        if update["type"] == "addRules" && update["behavior"] == "allow" {
            rules.extend(
                blocks(&update["rules"])
                    .iter()
                    .filter(|rule| {
                        rule["toolName"] == tool
                            && (whole || rule["ruleContent"].as_str().is_some_and(|c| !c.is_empty()))
                    })
                    .cloned(),
            );
        }
    }
    rules
}

/// The exact session rules that an Always response will send, with no clipping.
fn rule_label(rules: &[Value]) -> Option<String> {
    (!rules.is_empty()).then(|| json!(rules).to_string())
}

impl Request {
    /// What the agent sent.
    pub fn asked(&self) -> &Value {
        &self.input
    }

    /// What the safety brake stopped in it.
    pub fn braked(&self) -> &[Hit] {
        &self.braked
    }

    /// Answer of an AskUserQuestion request: allow it with `answers` (question text -> chosen
    /// label or typed text) added to the tool input, which is how the CLI takes the reply.
    pub fn answered(self, id: &str, answers: &serde_json::Map<String, Value>) -> String {
        let mut input = self.input;
        if let Some(obj) = input.as_object_mut() {
            obj.insert("answers".into(), Value::Object(answers.clone()));
        }
        json!({"type":"control_response","response":{
            "subtype":"success", "request_id":id,
            "response":{"behavior":"allow", "updatedInput":input}
        }})
        .to_string()
    }

    pub fn refused(self, id: &str, why: &str) -> String {
        json!({"type":"control_response","response":{
            "subtype":"success", "request_id":id, "response":{"behavior":"deny", "message":why}
        }})
        .to_string()
    }

    pub fn response(self, id: &str, allow: bool, always: bool) -> String {
        let mut reply = if allow {
            json!({"behavior":"allow", "updatedInput":self.input})
        } else {
            json!({"behavior":"deny", "message":"Denied by the user"})
        };
        if always && allow && self.braked.is_empty() {
            // Keep the CLI's suggested rule scope, never write user/project settings.
            // Without a scoped rule "always" is a plain allow: never a tool-wide rule.
            let rules = scoped_rules(&self.suggestions, &self.tool);
            if !rules.is_empty() {
                reply["updatedPermissions"] = json!([{
                    "type":"addRules", "rules":rules, "behavior":"allow", "destination":"session"
                }]);
            }
        }
        json!({"type":"control_response","response":{
            "subtype":"success", "request_id":id, "response":reply
        }})
        .to_string()
    }
}

/// Documented rejection frame of the subscription limit. Prose, HTTP 429 and sub-agent frames never count.
fn claude_quota(turn: &mut Turn, v: &Value, out: &mut Vec<ChatEvent>) {
    let session = v["session_id"].as_str();
    if field(v, "type") == "system" && field(v, "subtype") == "init" && v["parent_tool_use_id"].is_null() {
        match (&turn.quota_session, session) {
            (None, Some(id)) if crate::conversations::is_session_id(id) => turn.quota_session = Some(id.into()),
            (Some(known), Some(id)) if known == id => {}
            _ => turn.quota_conflict = true,
        }
        return;
    }
    if field(v, "type") != "rate_limit_event"
        || !v["parent_tool_use_id"].is_null()
        || turn.quota_conflict
        || turn.quota_sent
        || turn.quota_session.is_none()
        || turn.quota_session.as_deref() != session
        || !v["uuid"].as_str().is_some_and(crate::conversations::is_session_id)
    {
        return;
    }
    let info = &v["rate_limit_info"];
    if info["status"] == "rejected" && info["errorCode"] == "credits_required" {
        turn.quota_sent = true;
        out.push(ClaudeQuota {
            status: super::ClaudeQuotaStatus::CreditsRequired,
            resets_at: info["resetsAt"].as_u64().filter(|t| *t > 0),
        });
    }
}

fn claude(turn: &mut Turn, v: &Value, out: &mut Vec<ChatEvent>) {
    claude_quota(turn, v, out);
    if v["parent_tool_use_id"].is_null()
        && let Some(id) = v["session_id"].as_str()
    {
        turn.session_id = Some(id.to_string());
    }
    match field(v, "type") {
        "system" if v["subtype"] == "init" => {
            if let Some(model) = v["model"].as_str().filter(|m| super::valid_model(m)) {
                turn.model = Some(model.into());
                out.push(Models { models: vec![], current: Some(model.into()) });
            }
        }
        // A sub-agent in the background: its tool answered as soon as it started.
        "system" if v["subtype"] == "task_notification" => turn.end_agent(field(v, "tool_use_id"), out),
        "system" if v["parent_tool_use_id"].is_null() => claude_compaction(turn, v, out),
        "stream_event" if v["parent_tool_use_id"].is_null() => claude_stream(turn, &v["event"], out),
        "user" if v["origin"]["kind"] == "peer" => out.extend(ChatEvent::from_peer(&v["origin"])),
        "assistant" | "user" => claude_message(turn, v, out),
        "control_request" if v["request"]["subtype"] == "can_use_tool" => {
            claude_permission(turn, v, out);
        }
        "control_cancel_request" => {
            let id = field(v, "request_id");
            if turn.pending.remove(id).is_some() {
                out.push(PermissionCancelled { id: id.into() });
            }
        }
        "result" => {
            if v["is_error"] == true || field(v, "subtype").starts_with("error") {
                out.push(error(v));
            } else if !turn.sent_text
                && let Some(text) = v["result"].as_str()
                && !text.is_empty()
            {
                out.push(TextDelta { text: text.into() });
            }
            if let Some(models) = v["modelUsage"].as_object() {
                // Sub-agents can use another model, with a smaller window.
                let own = turn.model.as_deref().and_then(|model| models.get(model));
                turn.context_limit = own.into_iter().chain(models.values()).find_map(|m| m["contextWindow"].as_u64());
            }
            if let Some(usage) = v.get("usage") {
                // A command the CLI answers by itself ("/cost") uses nothing and says nothing about the context.
                let used = number(usage, "input_tokens") + number(usage, "output_tokens") > 0;
                if used || turn.context_used.is_some() {
                    turn.usage(usage, out);
                }
            }
            turn.finish(out);
        }
        "error" => out.push(error(v)),
        _ => {}
    }
}

/// The CLI condenses the conversation, on request or by itself in the middle of an answer.
fn claude_compaction(turn: &mut Turn, v: &Value, out: &mut Vec<ChatEvent>) {
    if v["status"] == "compacting" {
        out.push(CompactionState::Running.into());
    } else if v["compact_result"] == "failed" {
        out.push(CompactionState::Failed.into());
    } else if v["subtype"] == "compact_boundary" {
        let event = ChatEvent::compacted(&v["compact_metadata"]);
        if let Compaction { after: Some(tokens), .. } = event {
            turn.context_used = Some(tokens);
        }
        out.push(event);
    }
}

fn claude_message(turn: &mut Turn, v: &Value, out: &mut Vec<ChatEvent>) {
    let message = &v["message"];
    let usage = &message["usage"];
    let synthetic = message["model"] == super::SYNTHETIC;
    if usage["input_tokens"].is_number() && v["parent_tool_use_id"].is_null() && !synthetic {
        // Latest model call, including cached context. Result usage
        // totals every call in the turn.
        let input = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]
            .iter()
            .fold(0u64, |sum, key| sum.saturating_add(number(usage, key)));
        turn.last_input = Some(input);
        turn.context_used = Some(input.saturating_add(number(usage, "output_tokens")));
    }
    let parent = v["parent_tool_use_id"].as_str();
    for block in blocks(&message["content"]) {
        match (parent, block["text"].as_str().filter(|text| !text.is_empty())) {
            // The message to a sub-agent, of type "user", is in the call that started it.
            (Some(parent), Some(text)) if v["type"] == "assistant" => {
                out.push(SubagentText { parent_tool_id: parent.into(), text: text.into() });
            }
            (None, Some(text)) if synthetic => {
                turn.sent_text = true;
                out.push(TextDelta { text: super::plain_lines(text) });
            }
            _ => claude_block(turn, v, block, out),
        }
    }
}

fn claude_permission(turn: &mut Turn, v: &Value, out: &mut Vec<ChatEvent>) {
    let req = &v["request"];
    let id = field(v, "request_id");
    let tool = field(req, "tool_name");
    if id.is_empty() || tool.is_empty() || turn.pending.contains_key(id) {
        return;
    }
    let suggestions = blocks(&req["permission_suggestions"]).to_vec();
    let brake = crate::brake::hook::hits_of(field(req, "decision_reason")).unwrap_or_default();
    let always_rule = rule_label(&scoped_rules(&suggestions, tool)).filter(|_| brake.is_empty());
    turn.pending.insert(
        id.into(),
        Request {
            input: req["input"].clone(),
            tool: tool.into(),
            suggestions,
            braked: brake.clone(),
        },
    );
    out.push(PermissionRequest {
        id: id.into(),
        tool: tool.into(),
        // Preserve exactly what response() will put in updatedInput, including
        // arrays, large numbers, nested MCP parameters and multiline edits.
        summary: req["input"].to_string(),
        cwd: None,
        always_rule,
        brake,
    });
}

fn claude_stream(turn: &mut Turn, event: &Value, out: &mut Vec<ChatEvent>) {
    match field(event, "type") {
        "message_start" => {
            turn.partial_text.clear();
            turn.partial_thinking.clear();
            turn.thinking = false;
        }
        // Thoughts mostly come without a text. Their beginning and end still tell how long they took.
        "content_block_start" if matches!(field(&event["content_block"], "type"), "thinking" | "redacted_thinking") => {
            turn.thinking = true;
            out.push(ThinkingDelta { text: String::new() });
        }
        "content_block_stop" if std::mem::take(&mut turn.thinking) => out.push(ThinkingDelta { text: String::new() }),
        "content_block_delta" => {
            let delta = &event["delta"];
            match field(delta, "type") {
                "text_delta" => {
                    let text = field(delta, "text");
                    turn.sent_text = true;
                    turn.partial_text.push_str(text);
                    out.push(TextDelta { text: text.into() });
                }
                "thinking_delta" => {
                    let text = field(delta, "thinking");
                    turn.partial_thinking.push_str(text);
                    out.push(ThinkingDelta { text: text.into() });
                }
                _ => {} // Tool input arrives assembled on the assistant message.
            }
        }
        _ => {}
    }
}

/// Partial messages are followed by complete blocks. Send only the missing suffix.
fn remaining(partial: &mut String, full: &str) -> String {
    // More than one block of the same kind can share an assistant message.
    if partial.starts_with(full) {
        partial.drain(..full.len());
        return String::new();
    }
    let text = full
        .strip_prefix(partial.as_str())
        .unwrap_or(full)
        .to_string();
    partial.clear();
    text
}

/// One block of the message `v`, which can be a sub-agent's.
fn claude_block(turn: &mut Turn, v: &Value, b: &Value, out: &mut Vec<ChatEvent>) {
    let parent = v["parent_tool_use_id"].as_str();
    let own = v["type"] == "assistant" && parent.is_none();
    match field(b, "type") {
        "text" if own => {
            let text = remaining(&mut turn.partial_text, field(b, "text"));
            if !text.is_empty() {
                turn.sent_text = true;
                out.push(TextDelta { text });
            }
        }
        "thinking" if own => {
            let text = remaining(&mut turn.partial_thinking, field(b, "thinking"));
            if !text.is_empty() {
                out.extend(ChatEvent::thought(text));
            }
        }
        "tool_use" => {
            let id = field(b, "id");
            let name = field(b, "name");
            let input = &b["input"];
            let file_paths = crate::file_panel::tool_paths(name, input);
            let changes = changes::asked(name, input, "");
            if !changes.is_empty() {
                turn.asked.insert(id.into(), (name.into(), input.clone()));
            }
            out.push(ToolCall {
                id: id.into(),
                name: name.into(),
                input: short::input(input),
                recorded_at: (!file_paths.is_empty()).then(crate::file_panel::now_ms).flatten(),
                file_paths,
                parent: parent.map(str::to_owned),
                changes,
            });
            if matches!(name, "Task" | "Agent") {
                let agent = input["name"]
                    .as_str()
                    .or_else(|| input["subagent_type"].as_str())
                    .unwrap_or("general-purpose");
                turn.start_agent(id, agent, out);
            }
        }
        "tool_result" => {
            let id = field(b, "tool_use_id");
            let ok = b["is_error"] != true;
            // What the tool did, in the program's own form. It stands beside the message, so it is of its only answer.
            let answers = blocks(&v["message"]["content"]).iter().filter(|b| b["type"] == "tool_result").count();
            let told = if answers == 1 { &v["tool_use_result"] } else { &Value::Null };
            // The sub-agent goes on in the background: `task_notification` tells its end.
            let started = told["isAsync"] == true;
            let output = if started { String::new() } else { short::answer(&b["content"]) };
            let mut changes = if ok { changes::claude(told) } else { Vec::new() };
            if let Some((name, input)) = turn.asked.remove(id)
                && ok
                && changes.is_empty()
            {
                // A sub-agent's answer has no such form.
                changes = changes::asked(&name, &input, &output);
            }
            out.push(ToolResult { id: id.into(), ok, output, file_paths: Vec::new(), changes, ms: None });
            if !started {
                turn.end_agent(id, out);
            }
        }
        _ => {}
    }
}

fn codex(turn: &mut Turn, v: &Value, out: &mut Vec<ChatEvent>) {
    match field(v, "type") {
        "thread.started" => {
            if let Some(id) = v["thread_id"].as_str() {
                turn.session_id = Some(id.into());
            }
        }
        "item.started" | "item.updated" | "item.completed" => {
            codex_item(turn, &v["item"], v["type"] == "item.completed", out);
        }
        "turn.completed" => {
            if let Some(usage) = v.get("usage") {
                turn.usage(usage, out);
            }
            turn.finish(out);
        }
        "turn.failed" => {
            out.push(error(v));
            turn.finish(out);
        }
        // codex exec has no reply channel (and Ask runs read-only), so a request
        // could never be answered: show nothing rather than dead controls.
        "error" => out.push(error(v)),
        _ => {}
    }
}

/// Updates are item snapshots. A CLI that only reports completed items gives
/// one delta, while an updated item contributes just its newly appended text.
fn codex_text(turn: &mut Turn, item: &Value, done: bool, out: &mut Vec<ChatEvent>) {
    let id = field(item, "id");
    let full = field(item, "text");
    let previous = turn.snapshots.remove(id).unwrap_or_default();
    let text = full.strip_prefix(&previous).unwrap_or(full);
    let thought = item["type"] == "reasoning";
    if !text.is_empty() {
        out.push(if thought {
            ThinkingDelta { text: text.into() }
        } else {
            TextDelta { text: text.into() }
        });
    }
    if thought && done {
        out.push(ThinkingDelta { text: String::new() });
    }
    if !done {
        turn.snapshots.insert(id.into(), full.into());
    }
}

/// A tool of a server, named as Claude names it: the UI reads one form.
pub(crate) fn mcp_name(item: &Value) -> String {
    let part = |key: &str| item[key].as_str().filter(|s| !s.is_empty()).unwrap_or("mcp").to_string();
    format!("mcp__{}__{}", part("server"), part("tool"))
}

fn codex_item(turn: &mut Turn, item: &Value, done: bool, out: &mut Vec<ChatEvent>) {
    let id = field(item, "id");
    let kind = field(item, "type");
    let of_server = mcp_name(item);
    let web = web_step(item);
    let task = json!({"prompt": item["prompt"]});
    let changes = changes::codex(&item["changes"]);
    let files = changes::names(&changes);
    let (name, input) = match kind {
        "agent_message" | "reasoning" => return codex_text(turn, item, done, out),
        // Unanswerable (see `codex`): swallowed.
        "permission_request" => return,
        "command_execution" => (kind, &item["command"]),
        "file_change" => (kind, &files),
        "mcp_tool_call" => (of_server.as_str(), &item["arguments"]),
        "web_search" if web.is_null() && !done => return,
        "web_search" => (kind, &web),
        "collab_tool_call" => (field(item, "tool"), &task),
        "error" if done => {
            out.push(error(item));
            return;
        }
        _ => return,
    };
    // Some tools are first reported at completion, others have updates.
    let first = turn.calls.insert(id.into());
    if first {
        out.push(ToolCall {
            id: id.into(),
            name: name.into(),
            input: short::input(input),
            file_paths: crate::file_panel::tool_paths(kind, input),
            recorded_at: (kind == "file_change").then(crate::file_panel::now_ms).flatten(),
            parent: None,
            changes: changes.clone(),
        });
    }
    let ok = !matches!(field(item, "status"), "failed" | "declined" | "cancelled")
        && item["error"].is_null()
        && item["exit_code"].as_i64().unwrap_or(0) == 0;
    if done {
        out.push(ToolResult {
            id: id.into(),
            ok,
            output: codex_output(item),
            file_paths: if ok { crate::file_panel::tool_paths(kind, &item["changes"]) } else { Vec::new() },
            changes: if ok { changes } else { Vec::new() },
            ms: None,
        });
    }
    if kind == "collab_tool_call" {
        codex_agents(turn, item, first, done && !ok, out);
    }
}

fn codex_output(item: &Value) -> String {
    let kind = field(item, "type");
    if kind == "collab_tool_call" && item["error"].is_null() {
        // What the sub-agents said at the end.
        let states = item["agents_states"].as_object().into_iter().flat_map(|states| states.values());
        return short::output(&states.filter_map(|state| state["message"].as_str()).collect::<Vec<_>>().join("\n\n"));
    }
    short::answer(match kind {
        _ if !item["error"].is_null() => item.pointer("/error/message").unwrap_or(&item["error"]),
        "command_execution" => &item["aggregated_output"],
        "mcp_tool_call" => item.pointer("/result/content").unwrap_or(&item["result"]),
        "file_change" => &Value::Null,
        _ => &item["status"],
    })
}

/// A search of the web: what was searched for, or the page that was opened. Nothing while the agent has not told it yet.
pub(crate) fn web_step(item: &Value) -> Value {
    let action = &item["action"];
    let mut step = serde_json::Map::new();
    let query = [&action["query"], &item["query"], &action["queries"][0]].into_iter().find(|q| q.as_str().is_some_and(|q| !q.is_empty()));
    for (key, value) in [("query", query.unwrap_or(&Value::Null)), ("url", &action["url"]), ("pattern", &action["pattern"])] {
        if value.is_string() { step.insert(key.into(), value.clone()); }
    }
    if step.is_empty() { Value::Null } else { Value::Object(step) }
}

/// The app server tells about sub-agents with the names of the older output, spelled in camelCase.
pub(super) fn codex_collab(turn: &mut Turn, item: &Value, done: bool, out: &mut Vec<ChatEvent>) {
    let tool = field(item, "tool").chars().fold(String::new(), |mut name, c| {
        if c.is_ascii_uppercase() { name.push('_'); }
        name.push(c.to_ascii_lowercase());
        name
    });
    let item = json!({
        "id": item["id"], "type": "collab_tool_call", "tool": tool, "status": item["status"], "prompt": item["prompt"],
        "agent_name": item["model"], "receiver_thread_ids": item["receiverThreadIds"], "agents_states": item["agentsStates"]
    });
    codex_item(turn, &item, done, out);
}

/// spawn_agent can finish before the agent does. A later wait/close result
/// names the child thread, whose original spawn tool id belongs in the UI.
fn codex_agents(
    turn: &mut Turn,
    item: &Value,
    first: bool,
    failed: bool,
    out: &mut Vec<ChatEvent>,
) {
    let id = field(item, "id");
    let tool = field(item, "tool");
    let threads = blocks(&item["receiver_thread_ids"])
        .iter()
        .filter_map(Value::as_str);
    if tool == "spawn_agent" {
        if first {
            let name = item["agent_name"]
                .as_str()
                .or_else(|| item["agent_type"].as_str())
                .unwrap_or("agent");
            turn.start_agent(id, name, out);
        }
        for thread in threads.clone() {
            turn.threads.insert(thread.into(), id.into());
        }
        if failed || (item["status"] == "completed" && threads.clone().next().is_none()) {
            turn.end_agent(id, out);
        }
    }
    if let Some(states) = item["agents_states"].as_object() {
        for (thread, state) in states {
            if matches!(
                field(state, "status"),
                "completed" | "errored" | "failed" | "shutdown" | "not_found" | "notFound" | "interrupted"
            ) && let Some(parent) = turn.threads.remove(thread)
            {
                turn.end_agent(&parent, out);
            }
        }
    }
    if tool == "close_agent" && item["status"] == "completed" {
        for thread in threads {
            if let Some(parent) = turn.threads.remove(thread) {
                turn.end_agent(&parent, out);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::Payload;

    const CLAUDE: &str = include_str!("../../tests/fixtures/chat/claude.jsonl");
    const CODEX: &str = include_str!("../../tests/fixtures/chat/codex.jsonl");

    fn replay(agent: Agent, fixture: &str) -> Vec<Value> {
        let mut turn = Turn::default();
        let mut events = Vec::new();
        for row in fixture.lines() {
            let (next, emitted) = line(agent, turn, row);
            turn = next;
            for event in emitted {
                events.push(serde_json::to_value(event).unwrap());
            }
        }
        assert!(turn.done);
        events
    }

    const QUOTA_SESSION: &str = "11111111-2222-4333-8444-555555555555";
    const QUOTA_EVENT: &str = "11111111-2222-4333-8444-666666666666";

    fn quota_init() -> Value {
        json!({"type":"system","subtype":"init","session_id":QUOTA_SESSION,"uuid":"11111111-2222-4333-8444-777777777777"})
    }

    fn quota_rejected() -> Value {
        json!({"type":"rate_limit_event","session_id":QUOTA_SESSION,"uuid":QUOTA_EVENT,
            "rate_limit_info":{"status":"rejected","errorCode":"credits_required","resetsAt":1760000000}})
    }

    fn quota_events(rows: Vec<Value>) -> Vec<Value> {
        let jsonl = rows.into_iter().map(|row| row.to_string()).collect::<Vec<_>>().join("\n");
        replay(Agent::Claude, &jsonl).into_iter().filter(|e| e["type"] == "claude_quota").collect()
    }

    #[test]
    fn quota_diagnoses_only_documented_root_subscription_rejection() {
        let mut unrelated = quota_rejected();
        unrelated["session_id"] = json!("22222222-3333-4444-8555-666666666666");
        let mut worker = quota_rejected();
        worker["parent_tool_use_id"] = json!("subagent");
        let mut untyped = quota_rejected();
        untyped["rate_limit_info"].as_object_mut().unwrap().remove("errorCode");
        let mut malformed = quota_rejected();
        malformed["uuid"] = json!("not-a-uuid");
        let notices = quota_events(vec![
            quota_rejected(), // cannot bind itself before init
            quota_init(), unrelated, worker, untyped, malformed, quota_rejected(), quota_rejected(),
            json!({"type":"result","subtype":"error_during_execution","is_error":true}),
        ]);
        assert_eq!(notices, vec![json!({"type":"claude_quota","status":"credits_required","resetsAt":1760000000})]);
    }

    #[test]
    fn quota_ignores_generic_429_and_does_not_infer_reset_from_time_or_allowed_frame() {
        let mut allowed = quota_rejected();
        allowed["rate_limit_info"] = json!({"status":"allowed","resetsAt":1});
        let late = quota_rejected();
        assert!(quota_events(vec![
            quota_init(),
            json!({"type":"error","error":{"code":429,"message":"You've hit your usage limit, try again later"}}),
            json!({"type":"assistant","message":{"content":[{"type":"text","text":quota_rejected().to_string()}]}}),
            allowed,
            json!({"type":"result","subtype":"error_during_execution","is_error":true}),
            late, // no active turn
        ]).is_empty());
    }

    #[test]
    fn quota_conflicting_cli_initialization_cannot_rebind_the_observer() {
        let mut other = quota_init();
        other["session_id"] = json!("22222222-3333-4444-8555-666666666666");
        assert!(quota_events(vec![
            quota_init(), other, quota_rejected(),
            json!({"type":"result","subtype":"error_during_execution","is_error":true}),
        ]).is_empty());
    }

    #[test]
    fn a_long_write_keeps_its_path() {
        let payload = json!({"type":"assistant","message":{"content":[{
            "type":"tool_use","id":"write1","name":"Write",
            "input":{"content":"x".repeat(100_000),"file_path":"note.txt"}
        }]}});
        let (_, events) = line(Agent::Claude, Turn::default(), &payload.to_string());
        assert!(events.iter().any(|event| matches!(event, ToolCall { input, file_paths, recorded_at: Some(_), .. }
            if input.len() < 10_000 && file_paths == &["note.txt"]
                && serde_json::from_str::<Value>(input).is_ok_and(|input| input["file_path"] == "note.txt"))));
        let payload = json!({"type":"item.completed","item":{
            "type":"file_change","id":"change1","status":"completed",
            "changes":[{"path":"first.txt","kind":"add"},{"path":"second.txt","kind":"update"}]
        }});
        let (_, events) = line(Agent::Codex, Turn::default(), &payload.to_string());
        assert!(events.iter().any(|event| matches!(event, ToolResult { ok: true, file_paths, .. }
            if file_paths == &["first.txt", "second.txt"])));
    }

    #[test]
    fn claude_deltas_tools_task_approval_and_usage() {
        let events = replay(Agent::Claude, CLAUDE);
        assert_eq!(
            events,
            vec![
                json!({"type":"thinking_delta","text":"Check the docs."}),
                json!({"type":"tool_call","id":"read1","name":"Read","input":r#"{"file_path":"README.md"}"#}),
                json!({"type":"permission_request","id":"r1","tool":"Read","summary":r#"{"file_path":"README.md"}"#,"alwaysRule":json!([{"toolName":"Read","ruleContent":"README.md"}]).to_string()}),
                json!({"type":"tool_result","id":"read1","ok":false,"output":"No such file"}),
                json!({"type":"tool_call","id":"task1","name":"Task","input":r#"{"description":"Locate docs","prompt":"Find the guide","subagent_type":"Explore"}"#}),
                json!({"type":"subagent_start","parentToolId":"task1","agent":"Explore"}),
                json!({"type":"tool_result","id":"task1","ok":true,"output":"guide.md"}),
                json!({"type":"subagent_end","parentToolId":"task1","agent":"Explore"}),
                json!({"type":"text_delta","text":"See "}),
                json!({"type":"text_delta","text":"guide.md"}),
                json!({"type":"usage","inputTokens":88,"outputTokens":19,"contextUsed":92,"contextLimit":200000}),
                json!({"type":"turn_end","sessionId":"0219c825-8eef-410e-8aa1-1b53352a32c1","interrupted":false}),
            ]
        );
    }

    #[test]
    fn only_a_replayed_message_of_another_session_is_shown() {
        let own = json!({"type":"user","isReplay":true,"session_id":"s","parent_tool_use_id":null,"message":{"role":"user","content":"napraw"}});
        let (turn, events) = line(Agent::Claude, Turn::default(), &own.to_string());
        assert!(events.is_empty(), "{events:?}");
        let peer = json!({"type":"user","isReplay":true,"isSynthetic":true,"session_id":"s","parent_tool_use_id":null,
            "message":{"role":"user","content":"Another Claude session sent a message:\n<cross-session-message>…"},
            "origin":{"kind":"peer","from":"uds:/tmp/cc-socks/1.sock","name":"Worker A","body":"Gotowe?"}});
        let (_, events) = line(Agent::Claude, turn, &peer.to_string());
        assert_eq!(events, [PeerMessage { from: "Worker A".into(), address: "uds:/tmp/cc-socks/1.sock".into(), text: "Gotowe?".into() }]);
        assert!(events[0].speaks());
    }

    #[test]
    fn claude_complete_messages_and_result_fallback() {
        let fixture = r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"why"},{"type":"text","text":"yes"}]}}
{"type":"result","subtype":"success","result":"yes"}"#;
        let mut events = replay(Agent::Claude, fixture);
        assert_eq!(events.len(), 4);
        assert_eq!(events.remove(1), json!({"type":"thinking_delta","text":""}), "the thought ended");
        assert_eq!(events[0], json!({"type":"thinking_delta","text":"why"}));
        assert_eq!(events[1], json!({"type":"text_delta","text":"yes"}));
        let result = replay(Agent::Claude, fixture.lines().last().unwrap());
        assert_eq!(result[0], events[1]);
    }

    fn claude_rows(rows: &[Value]) -> Vec<Value> {
        replay(Agent::Claude, &rows.iter().map(Value::to_string).collect::<Vec<_>>().join("\n"))
    }

    /// The lines Claude 2.1.354 sends: its thoughts are empty, and the answer of Edit stands beside the message.
    #[test]
    fn a_step_tells_what_it_changed_and_thoughts_when_they_end() {
        let stream = |event: Value| json!({"type":"stream_event","parent_tool_use_id":null,"event":event});
        let result = |id: &str, content: &str, told: Value, failed: bool| json!({"type":"user","parent_tool_use_id":null,"tool_use_result":told,
            "message":{"role":"user","content":[{"type":"tool_result","tool_use_id":id,"content":content,"is_error":failed}]}});
        let edit = json!({"file_path":"/app/a.ts","old_string":"b","new_string":"c"});
        let events = claude_rows(&[
            stream(json!({"type":"message_start"})),
            stream(json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}})),
            stream(json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"x"}})),
            json!({"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"thinking","thinking":"","signature":"x"}]}}),
            stream(json!({"type":"content_block_stop","index":0})),
            stream(json!({"type":"content_block_start","index":1,"content_block":{"type":"tool_use"}})),
            json!({"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"e1","name":"Edit","input":edit}]}}),
            stream(json!({"type":"content_block_stop","index":1})),
            result("e1", "The file /app/a.ts has been updated successfully.", json!({"filePath":"/app/a.ts","oldString":"b","newString":"c","structuredPatch":[
                {"oldStart":7,"oldLines":2,"newStart":7,"newLines":2,"lines":[" a","-b","+c"]}]}), false),
            json!({"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"e2","name":"Edit","input":edit}]}}),
            result("e2", "String to replace not found in file.", json!("Error: String to replace not found in file."), true),
            json!({"type":"result","subtype":"success","result":""}),
        ]);
        let kinds: Vec<_> = events.iter().map(|event| event["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["thinking_delta", "thinking_delta", "tool_call", "tool_result", "tool_call", "tool_result", "turn_end"]);
        assert_eq!(events[1], json!({"type":"thinking_delta","text":""}));
        assert_eq!(events[3]["changes"], json!([{"path":"/app/a.ts","kind":"update","added":1,"removed":1,"hunks":[{"old":7,"new":7,"lines":[" a","-b","+c"]}]}]));
        assert!(events[5]["changes"].is_null(), "a step that failed changed nothing");
    }

    /// Two real runs of Claude 2.1.354: a sub-agent it waits for, and one that works beside it.
    #[test]
    fn a_sub_agent_keeps_its_steps_and_words_to_itself() {
        let own = |kind: &str, block: Value| json!({"type":kind,"parent_tool_use_id":"a1","subagent_type":"Explore","message":{"content":[block]}});
        let call = json!({"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"a1","name":"Agent",
            "input":{"description":"Write a note","prompt":"Write it","subagent_type":"Explore"}}]}});
        let answer = |told: Value| json!({"type":"user","parent_tool_use_id":null,"tool_use_result":told,
            "message":{"content":[{"type":"tool_result","tool_use_id":"a1","content":[{"type":"text","text":"The note is ready."}]}]}});
        let steps = [
            own("user", json!({"type":"text","text":"Write it"})),
            own("assistant", json!({"type":"thinking","thinking":"","signature":"x"})),
            own("assistant", json!({"type":"tool_use","id":"w1","name":"Write","input":{"file_path":"n.md","content":"one\ntwo\n"}})),
            own("user", json!({"type":"tool_result","tool_use_id":"w1","content":"File created successfully at: n.md"})),
        ];
        let said = json!({"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"text","text":"I wait for it."}]}});
        let done = json!({"type":"result","subtype":"success","result":"I wait for it."});
        let kinds = |events: &[Value]| events.iter().map(|event| event["type"].as_str().unwrap().to_owned()).collect::<Vec<_>>();

        let mut rows = vec![call.clone()];
        rows.extend(steps.clone());
        rows.extend([answer(json!({"agentId":"x","status":"completed","totalDurationMs":4000})), said.clone(), done.clone()]);
        let events = claude_rows(&rows);
        assert_eq!(kinds(&events), ["tool_call", "subagent_start", "tool_call", "tool_result", "tool_result", "subagent_end", "text_delta", "turn_end"]);
        assert_eq!(events[2]["parent"], "a1");
        assert_eq!(events[3]["changes"][0]["kind"], "add", "its answers tell no change: it is taken from what it asked for");
        assert_eq!((&events[3]["changes"][0]["added"], &events[4]["output"]), (&json!(2), &json!("The note is ready.")));

        let mut rows = vec![call, answer(json!({"isAsync":true,"agentId":"x","status":"async_launched"})), said];
        rows.extend(steps);
        rows.push(own("assistant", json!({"type":"text","text":"The note is ready."})));
        rows.extend([json!({"type":"system","subtype":"task_notification","task_id":"x","tool_use_id":"a1","status":"completed"}), done]);
        let events = claude_rows(&rows);
        assert_eq!(kinds(&events), ["tool_call", "subagent_start", "tool_result", "text_delta", "tool_call", "tool_result", "subagent_text", "subagent_end", "turn_end"]);
        assert_eq!(events[2]["output"], "", "it has only just begun");
        assert_eq!(events[6], json!({"type":"subagent_text","parentToolId":"a1","text":"The note is ready."}));
    }

    /// The lines Claude 2.1.354 sends for "/compact".
    #[test]
    fn a_condensed_conversation_tells_the_tokens_before_and_after() {
        let events = claude_rows(&[
            json!({"type":"system","subtype":"status","status":"compacting"}),
            json!({"type":"system","subtype":"status","status":null,"compact_result":"success"}),
            json!({"type":"system","subtype":"init","model":"claude-example"}),
            json!({"type":"system","subtype":"compact_boundary","compact_metadata":{"trigger":"manual","pre_tokens":31900,"post_tokens":10400}}),
            json!({"type":"user","isSynthetic":true,"message":{"role":"user","content":"The summary, only for the model."}}),
            json!({"type":"user","message":{"role":"user","content":"<local-command-stdout>Compacted </local-command-stdout>"}}),
            json!({"type":"result","subtype":"success","result":"","num_turns":0,"usage":{"input_tokens":0,"output_tokens":0},"modelUsage":{}}),
        ]);
        assert_eq!(events, vec![
            json!({"type":"compaction","state":"running"}),
            json!({"type":"models","models":[],"current":"claude-example"}),
            json!({"type":"compaction","state":"done","before":31900,"after":10400}),
            json!({"type":"usage","inputTokens":0,"outputTokens":0,"contextUsed":10400,"contextLimit":null}),
            json!({"type":"turn_end","sessionId":null,"interrupted":false}),
        ]);

        let failed = claude_rows(&[
            json!({"type":"system","subtype":"status","status":"compacting"}),
            json!({"type":"system","subtype":"status","status":null,"compact_result":"failed","compact_error":"Not enough messages to compact."}),
            json!({"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"Not enough messages to compact."}],"usage":{"input_tokens":0,"output_tokens":0}}}),
            json!({"type":"result","subtype":"success","result":"Not enough messages to compact.","usage":{"input_tokens":0,"output_tokens":0}}),
        ]);
        assert_eq!(failed[1], json!({"type":"compaction","state":"failed"}));
        assert_eq!(failed[2]["type"], "text_delta");
        assert_eq!(failed[3]["type"], "turn_end", "nothing was used, so nothing is said about it");

        // A sub-agent condenses its own conversation, not this one.
        let own = claude_rows(&[
            json!({"type":"system","subtype":"compact_boundary","parent_tool_use_id":"task1","compact_metadata":{"pre_tokens":5,"post_tokens":1}}),
            json!({"type":"result","subtype":"success","result":""}),
        ]);
        assert_eq!(own.len(), 1);
    }

    #[test]
    fn a_command_the_cli_answers_by_itself_does_not_empty_the_context() {
        let events = claude_rows(&[
            json!({"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"Total cost: $0.02\nTotal time: 5 s"}],"usage":{"input_tokens":0,"output_tokens":0}}}),
            json!({"type":"result","subtype":"success","result":"Total cost: $0.02\nTotal time: 5 s","usage":{"input_tokens":0,"output_tokens":0},"modelUsage":{"claude-example":{"contextWindow":200000}}}),
        ]);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0], json!({"type":"text_delta","text":"Total cost: $0.02  \nTotal time: 5 s"}), "the chat shows Markdown: a line stays a line");
        assert_eq!(events[1]["type"], "turn_end");
        let table = "## Context\n\n| Part | Tokens |\n|---|---|\n| Messages | 5 |";
        assert_eq!(super::super::plain_lines(table), table, "Markdown stays as it is");
    }

    #[test]
    fn the_window_is_that_of_the_conversation_not_of_its_sub_agents() {
        let events = claude_rows(&[
            json!({"type":"system","subtype":"init","model":"claude-large"}),
            json!({"type":"result","subtype":"success","result":"","usage":{"input_tokens":5,"output_tokens":1},
                "modelUsage":{"a-small-helper":{"contextWindow":200000},"claude-large":{"contextWindow":1000000}}}),
        ]);
        assert_eq!(events[1]["contextLimit"], 1000000);
    }

    #[test]
    fn codex_spawn_and_later_wait_have_the_same_parent() {
        let mut events = replay(Agent::Codex, CODEX);
        assert_eq!(events.len(), 13);
        assert_eq!(events.remove(1), json!({"type":"thinking_delta","text":""}), "the thought ended");
        assert_eq!(
            events[0],
            json!({"type":"thinking_delta","text":"Look for a guide."})
        );
        assert_eq!(
            events[1],
            json!({"type":"tool_call","id":"item_1","name":"command_execution","input":"ls docs"})
        );
        assert_eq!(
            events[2],
            json!({"type":"tool_result","id":"item_1","ok":true,"output":"guide.md\n"})
        );
        assert_eq!(events[3]["name"], "spawn_agent");
        assert_eq!(
            events[4],
            json!({"type":"subagent_start","parentToolId":"item_2","agent":"explorer"})
        );
        assert_eq!(events[5]["id"], "item_2");
        assert_eq!(events[6]["name"], "wait");
        assert_eq!(events[7]["id"], "item_3");
        assert_eq!(
            events[8],
            json!({"type":"subagent_end","parentToolId":"item_2","agent":"explorer"})
        );
        assert_eq!(
            events[9],
            json!({"type":"text_delta","text":"See docs/guide.md."})
        );
        assert_eq!(
            events[10],
            json!({"type":"usage","inputTokens":768,"outputTokens":51,"contextUsed":null,"contextLimit":null})
        );
        assert_eq!(
            events[11],
            json!({"type":"turn_end","sessionId":"0197a3d8-d0e2-7107-831b-a43876e3ef18","interrupted":false})
        );
    }

    #[test]
    fn codex_snapshots_permissions_and_mcp_results() {
        let rows = include_str!("../../tests/fixtures/chat/codex-updates.jsonl");
        let events = replay(Agent::Codex, rows);
        // Codex permission requests can never be answered: none is emitted.
        assert!(events.iter().all(|e| e["type"] != "permission_request"));
        assert_eq!(events.len(), 6);
        assert_eq!(events[0], json!({"type":"text_delta","text":"Part"}));
        assert_eq!(events[1], json!({"type":"text_delta","text":"ial"}));
        assert_eq!(events[2]["name"], "mcp__docs__read_docs");
        assert_eq!(
            events[3],
            json!({"type":"tool_result","id":"b","ok":true,"output":"Guide"})
        );
        assert_eq!(events[4]["contextUsed"], 57);
        assert_eq!(events[4]["contextLimit"], 128000);
    }

    #[test]
    fn errors_and_exit_codes() {
        let claude = replay(
            Agent::Claude,
            include_str!("../../tests/fixtures/chat/claude-error.jsonl"),
        );
        assert_eq!(
            claude[0],
            json!({"type":"error","message":"Tool execution failed"})
        );
        let codex = replay(
            Agent::Codex,
            include_str!("../../tests/fixtures/chat/codex-error.jsonl"),
        );
        assert_eq!(codex[1]["ok"], false);
        assert_eq!(codex[2], json!({"type":"error","message":"Retrying"}));
        assert_eq!(codex[3], json!({"type":"error","message":"Out of retries"}));
        for events in [claude, codex] {
            assert_eq!(events.last().unwrap()["type"], "turn_end");
        }
    }

    #[test]
    fn claude_control_replies_echo_input_and_limit_always_to_the_session() {
        let request = CLAUDE
            .lines()
            .find(|row| row.contains("control_request"))
            .unwrap();
        let answer = |allow, always| {
            let (mut turn, _) = line(Agent::Claude, Turn::default(), request);
            let reply = turn
                .pending
                .remove("r1")
                .unwrap()
                .response("r1", allow, always);
            serde_json::from_str::<Value>(&reply).unwrap()
        };
        let single = answer(true, false);
        assert_eq!(
            single,
            json!({"type":"control_response","response":{
                "subtype":"success","request_id":"r1",
                "response":{"behavior":"allow","updatedInput":{"file_path":"README.md"}}
            }})
        );
        let always = answer(true, true);
        let rule = &always["response"]["response"]["updatedPermissions"][0];
        assert_eq!(rule["destination"], "session");
        assert_eq!(rule["rules"][0]["ruleContent"], "README.md");
        let denied = answer(false, true);
        assert_eq!(denied["response"]["response"]["behavior"], "deny");
        assert!(
            denied["response"]["response"]
                .get("updatedPermissions")
                .is_none()
        );
    }

    #[test]
    fn always_never_falls_back_to_a_tool_wide_rule() {
        let ask = |suggestions: Value| {
            let row = json!({"type":"control_request","request_id":"r9","request":{
                "subtype":"can_use_tool","tool_name":"Bash","input":{"command":"ls"},
                "permission_suggestions": suggestions
            }})
            .to_string();
            let (mut turn, events) = line(Agent::Claude, Turn::default(), &row);
            let reply = turn.pending.remove("r9").unwrap().response("r9", true, true);
            (events, serde_json::from_str::<Value>(&reply).unwrap())
        };
        // No suggestion: plain allow, no scope shown.
        let (events, reply) = ask(json!([]));
        assert!(serde_json::to_value(&events[0]).unwrap()["alwaysRule"].is_null());
        assert!(reply["response"]["response"].get("updatedPermissions").is_none());
        // A rule naming only the tool is tool-wide: ignored.
        let (events, reply) = ask(json!([{"type":"addRules","behavior":"allow","rules":[{"toolName":"Bash"}]}]));
        assert!(serde_json::to_value(&events[0]).unwrap()["alwaysRule"].is_null());
        assert!(reply["response"]["response"].get("updatedPermissions").is_none());
        // A scoped rule is offered and shows its scope.
        let (events, reply) = ask(json!([{"type":"addRules","behavior":"allow","rules":[{"toolName":"Bash","ruleContent":"ls:*"}]}]));
        assert_eq!(serde_json::to_value(&events[0]).unwrap()["alwaysRule"],
            reply["response"]["response"]["updatedPermissions"][0]["rules"].to_string());
        assert_eq!(
            reply["response"]["response"]["updatedPermissions"][0]["rules"][0]["ruleContent"],
            "ls:*"
        );
    }

    #[test]
    fn looking_at_a_page_needs_no_question_and_acting_on_it_can_be_allowed_for_the_session() {
        let ask = |tool: &str, input: Value| {
            let row = json!({"type":"control_request","request_id":"r9","request":{
                "subtype":"can_use_tool","tool_name":tool,"input":input,
                "permission_suggestions":[{"type":"addRules","behavior":"allow","rules":[{"toolName":tool}]}]
            }})
            .to_string();
            let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &row);
            let reply = turn.allow_looking(&mut events);
            (turn, events, reply)
        };
        let browser = crate::browser_tool::CLI_NAME;
        let (turn, events, reply) = ask(browser, json!({"action":"snapshot"}));
        assert!(events.is_empty() && turn.pending.is_empty());
        let reply = serde_json::from_str::<Value>(&reply.unwrap()).unwrap();
        assert_eq!(reply["response"]["request_id"], "r9");
        assert_eq!(reply["response"]["response"], json!({"behavior":"allow","updatedInput":{"action":"snapshot"}}));

        let (mut turn, events, reply) = ask(browser, json!({"action":"click","text":"Kup teraz"}));
        assert!(reply.is_none());
        assert!(serde_json::to_value(&events[0]).unwrap()["alwaysRule"].as_str().unwrap().contains(browser));
        let always = turn.pending.remove("r9").unwrap().response("r9", true, true);
        assert!(always.contains("updatedPermissions"));

        // The same words for a tool of another server change nothing.
        let (_, events, reply) = ask("mcp__other__browser", json!({"action":"snapshot"}));
        assert!(reply.is_none());
        assert!(serde_json::to_value(&events[0]).unwrap()["alwaysRule"].is_null());
    }

    #[test]
    fn permission_details_match_the_approved_input_and_every_rule() {
        let input = json!({"command": "line one\nline two", "nested": [9007199254740993u64, {"path": "/full/path"}]});
        let rules = json!([{"toolName":"Bash","ruleContent":"x".repeat(800)},{"toolName":"Bash","ruleContent":"last:*"}]);
        let request = json!({"type":"control_request","request_id":"r","request":{
            "subtype":"can_use_tool","tool_name":"Bash","input":input,
            "permission_suggestions":[{"type":"addRules","behavior":"allow","rules":rules}]
        }});
        let (mut turn, events) = line(Agent::Claude, Turn::default(), &request.to_string());
        let PermissionRequest { summary, always_rule, .. } = &events[0] else { panic!() };
        let response = turn.pending.remove("r").unwrap().response("r", true, true);
        let response = serde_json::from_str::<Value>(&response).unwrap();
        let reply = &response["response"]["response"];
        assert_eq!(*summary, reply["updatedInput"].to_string());
        assert_eq!(always_rule.as_ref().unwrap(), &reply["updatedPermissions"][0]["rules"].to_string());
        assert!(always_rule.as_ref().unwrap().contains("last:*"));
    }

    #[test]
    fn cancelled_requests_expire_and_do_not_apply_to_a_future_tool() {
        let row = CLAUDE
            .lines()
            .find(|row| row.contains("control_request"))
            .unwrap();
        let (turn, _) = line(Agent::Claude, Turn::default(), row);
        let (turn, events) = line(
            Agent::Claude,
            turn,
            r#"{"type":"control_cancel_request","request_id":"r1"}"#,
        );
        assert!(turn.pending.is_empty());
        assert_eq!(events, vec![PermissionCancelled { id: "r1".into() }]);
    }

    #[test]
    fn payload_is_flat_and_unknown_lines_say_nothing() {
        let payload = Payload {
            chat_id: "c1",
            event: TurnStart,
        };
        assert_eq!(
            serde_json::to_value(payload).unwrap(),
            json!({"chatId":"c1","type":"turn_start"})
        );
        for row in ["not JSON", r#"{"type":"unknown"}"#, ""] {
            assert!(line(Agent::Codex, Turn::default(), row).1.is_empty());
        }
    }

    #[test]
    fn full_access_does_not_answer_what_the_safety_brake_stopped() {
        let ask = |reason: &str, command: &str| {
            json!({"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":command},
                "decision_reason":reason,"permission_suggestions":[{"type":"addRules","behavior":"allow","rules":[{"toolName":"Bash","ruleContent":"gh:*"}]}]}}).to_string()
        };
        let hits = r#"desk-brake:[{"kind":"publish","what":"A release","target":"me/app v1"}]"#;
        // What the hook says counts, and a command that came without the hook is looked at here.
        for (reason, command) in [(hits, "./x"), ("", "gh release create v1")] {
            let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &ask(reason, command));
            assert_eq!(turn.brake(&mut events, std::path::Path::new("/nowhere"), None, &mut Consents::default()), None);
            assert_eq!(turn.allow_yolo(&mut events), None, "{command}");
            let [PermissionRequest { brake, always_rule: None, .. }] = events.as_slice() else { panic!("{events:?}") };
            assert!(brake[0].target.contains("v1"));
            // "Always" adds no rule, even when an old window sends it.
            let reply = turn.pending.remove("r1").unwrap().response("r1", true, true);
            assert!(reply.contains("allow") && !reply.contains("updatedPermissions"));
        }
        // Another way exists: the agent is told, and the person hears nothing.
        let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &ask("", "rm -rf /nowhere/else"));
        let refusal = turn.brake(&mut events, std::path::Path::new("/nowhere/app"), None, &mut Consents::default());
        if crate::brake::target::Trash::here().is_some() {
            let (line, undone) = refusal.unwrap();
            assert!(line.contains("safety brake") && undone.is_empty() && events.is_empty() && turn.pending.is_empty());
        }
        let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &ask("", "ls"));
        assert_eq!(turn.brake(&mut events, std::path::Path::new("/nowhere"), None, &mut Consents::default()), None);
        assert!(turn.allow_yolo(&mut events).is_some());
    }

    #[test]
    fn what_the_person_already_allowed_goes_on_also_in_the_quiet() {
        let ask = |reason: &str, command: &str| {
            json!({"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":command},"decision_reason":reason}}).to_string()
        };
        let release_of = |target: &str| {
            use crate::brake::Word;
            let (repo, version) = target.split_once(' ').unwrap();
            vec![Hit { kind: crate::brake::Kind::Publish, what: "A release".into(), target: target.into(), named: vec![Word::Repo(repo.into()), Word::Version(version.into())], rule_id: None, rule_name: None }]
        };
        let told = |target: &str| format!("desk-brake:{}", json!(release_of(target)));
        let goes_on = |line_of: String, nobody: Option<Mode>| {
            let mut consents = Consents::default();
            consents.allowed(&release_of("me/app v1.2"), Instant::now());
            let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &line_of);
            turn.brake(&mut events, std::path::Path::new("/nowhere"), nobody, &mut consents).is_none() && turn.allow_yolo(&mut events).is_some()
        };
        let release = "gh release create v1.2 -R me/app";
        assert!(goes_on(ask(&told("me/app v1.2"), release), None));
        assert!(goes_on(ask(&told("me/app v1.2"), release), Some(Mode::Chat)));
        // Another folder than Desk knows, a hook of somebody else that names the allowed target, and no word of the hook.
        assert!(!goes_on(ask(&told("other/app v1.2"), release), None));
        assert!(!goes_on(ask(&told("me/app v1.2"), "gh release create v1.3 -R me/app"), None));
        assert!(!goes_on(ask(&told("me/app v1.2"), "./publish-something"), None));
        assert!(!goes_on(ask("", release), None));
    }

    #[test]
    fn in_the_quiet_of_the_evening_the_safety_brake_refuses_at_once() {
        let ask = json!({"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"gh release create v1"}}}).to_string();
        let folder = std::path::Path::new("/nowhere");
        let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &ask);
        let (reply, undone) = turn.brake(&mut events, folder, Some(Mode::Chat), &mut Consents::default()).unwrap();
        assert!(reply.contains("deny") && reply.contains("until the morning") && undone[0].target.contains("v1"));
        assert!(events.is_empty() && turn.pending.is_empty(), "no card");
        // A card that hung before gets the same answer, and one of somebody else stays.
        let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &ask);
        assert_eq!(turn.brake(&mut events, folder, None, &mut Consents::default()), None);
        let other = ask.replace("r1", "r2").replace("gh release create v1", "ls");
        let (mut turn, _) = line(Agent::Claude, turn, &other);
        let refused = turn.refuse_braked();
        assert!(refused.len() == 1 && refused[0].0 == "r1" && refused[0].1.contains("until the morning") && refused[0].2 == undone);
        assert!(turn.pending.contains_key("r2") && turn.refuse_braked().is_empty());
    }

    #[test]
    fn a_question_answer_is_sent_as_answers_in_the_updated_input() {
        let request = Request {
            input: json!({"questions":[{"question":"Which db?","options":[{"label":"pg"},{"label":"sqlite"}]}]}),
            tool: "AskUserQuestion".into(),
            suggestions: vec![],
            braked: vec![],
        };
        let mut answers = serde_json::Map::new();
        answers.insert("Which db?".into(), json!("sqlite"));
        let reply: Value = serde_json::from_str(&request.answered("r1", &answers)).unwrap();
        assert_eq!(reply["response"]["request_id"], "r1");
        assert_eq!(reply["response"]["response"]["behavior"], "allow");
        let input = &reply["response"]["response"]["updatedInput"];
        assert_eq!(input["answers"]["Which db?"], "sqlite");
        assert_eq!(input["questions"][0]["question"], "Which db?");
    }

    #[test]
    fn allow_yolo_approves_tool_requests_but_keeps_user_questions() {
        let bash = json!({"type":"control_request","request_id":"r1","request":{
            "subtype":"can_use_tool","tool_name":"Bash","input":{"command":"git status"}
        }});
        let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &bash.to_string());
        let reply = turn.allow_yolo(&mut events).expect("YOLO should auto-approve Bash");
        assert!(events.is_empty());
        assert!(turn.pending.is_empty());
        let v: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(v["response"]["request_id"], "r1");
        assert_eq!(v["response"]["response"]["behavior"], "allow");

        let question = json!({"type":"control_request","request_id":"r2","request":{
            "subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[]}
        }});
        let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &question.to_string());
        assert!(turn.allow_yolo(&mut events).is_none());
        assert_eq!(events.len(), 1);
        assert!(turn.pending.contains_key("r2"));
    }

    #[test]
    fn allow_desk_gated_passes_only_desk_server_gated_tools() {
        for tool in ["mcp__desk__handoff_conversation", "mcp__desk__check_changed", "mcp__desk__workflow_guide", "mcp__desk__workflow_draft"] {
            let req = json!({"type":"control_request","request_id":"r1","request":{
                "subtype":"can_use_tool","tool_name":tool,"input":{}
            }});
            let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &req.to_string());
            let reply = turn.allow_desk_gated(&mut events, false).expect("Desk-gated MCP tool should skip duplicate CLI prompt");
            assert!(events.is_empty());
            assert!(turn.pending.is_empty());
            let v: Value = serde_json::from_str(&reply).unwrap();
            assert_eq!(v["response"]["request_id"], "r1");
            assert_eq!(v["response"]["response"]["behavior"], "allow");
        }
        // workflow_report is auto-allowed only for active swarm members.
        let report = json!({"type":"control_request","request_id":"r3","request":{
            "subtype":"can_use_tool","tool_name":"mcp__desk__workflow_report","input":{}
        }});
        let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &report.to_string());
        assert!(turn.allow_desk_gated(&mut events, false).is_none());
        let reply = turn.allow_desk_gated(&mut events, true).expect("swarm member workflow_report should skip CLI prompt");
        assert!(events.is_empty());
        let v: Value = serde_json::from_str(&reply).unwrap();
        assert_eq!(v["response"]["request_id"], "r3");
        assert_eq!(v["response"]["response"]["behavior"], "allow");

        for tool in ["Bash", "mcp__other__handoff_conversation", "mcp__other__workflow_draft", "mcp__desk__open_session", "mcp__desk__workflow_start"] {
            let req = json!({"type":"control_request","request_id":"r2","request":{
                "subtype":"can_use_tool","tool_name":tool,"input":{}
            }});
            let (mut turn, mut events) = line(Agent::Claude, Turn::default(), &req.to_string());
            assert!(turn.allow_desk_gated(&mut events, true).is_none(), "{tool} must not be auto-allowed");
            assert_eq!(events.len(), 1);
            assert!(turn.pending.contains_key("r2"));
        }
    }

    #[test]
    fn perf_chat_jsonl_decode_vs_pty_raw_passthrough() {
        use std::hint::black_box;
        use std::time::Instant;

        // Build 10,000 realistic Claude stream-json lines (text deltas + tool_use + tool_result).
        const ROUNDS: usize = 500;
        let rows: Vec<&str> = CLAUDE.lines().filter(|l| !l.is_empty()).collect();
        let mut total_jsonl_bytes = 0usize;
        let mut total_events = 0usize;
        let mut serialized_ipc_bytes = 0usize;

        let t_chat = Instant::now();
        for _ in 0..ROUNDS {
            let mut turn = Turn::default();
            for row in &rows {
                total_jsonl_bytes += row.len() + 1;
                let (next, emitted) = line(Agent::Claude, turn, row);
                turn = next;
                for event in emitted {
                    let payload = Payload {
                        chat_id: "perf-chat",
                        event,
                    };
                    let encoded = serde_json::to_vec(&payload).unwrap();
                    serialized_ipc_bytes += encoded.len();
                    black_box(encoded);
                    total_events += 1;
                }
            }
        }
        let chat_ms = t_chat.elapsed().as_secs_f64() * 1000.0;

        // Compare against PTY raw 64 KB chunk forwarding (exact hot loop in pty.rs) for the same byte volume.
        let pty_stream = vec![b'x'; total_jsonl_bytes];
        let mut forwarded_bytes = 0usize;
        let mut pty_chunks = 0usize;
        let t_pty = Instant::now();
        for chunk in pty_stream.chunks(64 * 1024) {
            let frame = chunk.to_vec();
            forwarded_bytes += frame.len();
            black_box(frame);
            pty_chunks += 1;
        }
        let pty_ms = t_pty.elapsed().as_secs_f64() * 1000.0;

        assert_eq!(forwarded_bytes, total_jsonl_bytes);
        assert!(total_events > 0);
        println!(
            "RUST_PERF_JSON={{\"rounds\":{},\"lines\":{},\"inputBytes\":{},\"events\":{},\"ipcJsonBytes\":{},\"ptyChunks\":{},\"chatMs\":{:.3},\"ptyMs\":{:.3},\"ratio\":{:.1}}}",
            ROUNDS,
            ROUNDS * rows.len(),
            total_jsonl_bytes,
            total_events,
            serialized_ipc_bytes,
            pty_chunks,
            chat_ms,
            pty_ms,
            if pty_ms > 0.0 { chat_ms / pty_ms } else { 0.0 }
        );
    }
}
