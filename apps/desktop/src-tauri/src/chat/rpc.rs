//! Line-delimited stdio. One outstanding client request during startup, then
//! one prompt at a time. Server request ids are a separate namespace.
use super::{Agent, ChatEvent, CompactionState, Config, ModelInfo, Permission, parse::Turn, policy::AskPolicy, valid_session};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use tempfile::NamedTempFile;

// Subset of codex app-server generate-json-schema (0.177.1), v1 initialize
// and v2 threads/turns. Codex omits the jsonrpc member. ACP requires it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThreadParams<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    thread_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    exclude_turns: Option<bool>,
    cwd: &'a Path,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
    approval_policy: &'static str,
    approvals_reviewer: &'static str,
    sandbox: &'static str,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum UserInput<'a> {
    Text { text: &'a str },
    LocalImage { path: &'a Path },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TurnStartParams<'a> {
    thread_id: &'a str,
    input: Vec<UserInput<'a>>,
    model: Option<&'a str>,
    effort: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TurnInterruptParams<'a> {
    thread_id: &'a str,
    turn_id: &'a str,
}

#[derive(Deserialize)]
struct Identity {
    id: String,
}

#[derive(Deserialize)]
struct ThreadResponse {
    thread: Identity,
}

#[derive(Deserialize)]
struct TurnResponse {
    turn: Identity,
}

#[derive(Deserialize, Serialize, Clone, PartialEq, Eq, Hash)]
#[serde(untagged)]
enum RequestId {
    Number(i64),
    Text(String),
}

#[derive(Deserialize)]
struct Message {
    id: Option<RequestId>,
    method: Option<String>,
    #[serde(default)]
    params: Value,
    #[serde(default)]
    result: Value,
    #[serde(default)]
    error: Value,
}

/// `models` of an ACP session/new result: the list and the current model id.
pub(super) fn models(result: &Value) -> Option<(Vec<ModelInfo>, Option<String>)> {
    if let Some(model) = model_option(result) {
        let list = model["options"].as_array()?.iter().filter_map(|row| {
            let id = row["value"].as_str().filter(|id| super::valid_model(id))?;
            Some(ModelInfo { id: id.into(), name: row["name"].as_str().unwrap_or(id).into() })
        }).collect::<Vec<_>>();
        return (!list.is_empty()).then(|| (list, model["currentValue"].as_str().map(str::to_owned)));
    }
    let state = &result["models"];
    let list: Vec<_> = state["availableModels"]
        .as_array()?
        .iter()
        .filter_map(|m| {
            let id = m["modelId"].as_str()?;
            if !super::valid_model(id) { return None; }
            Some(ModelInfo {
                id: id.into(),
                name: m["name"].as_str().unwrap_or(id).into(),
            })
        })
        .collect();
    (!list.is_empty()).then(|| (list, state["currentModelId"].as_str().map(str::to_owned)))
}

fn model_option(result: &Value) -> Option<&Value> {
    result["configOptions"].as_array()?.iter().find(|row| row["id"] == "model" && row["type"] == "select")
}

enum Approval {
    CommandOrFile,
    /// Codex asks for a tool of an MCP server with an empty form. `session`: it may stay allowed.
    Mcp { session: bool },
    Legacy,
    Acp { options: Vec<Value> },
}

impl Approval {
    fn decision(&self, allow: bool) -> Value {
        match self {
            Self::CommandOrFile => json!({"decision": if allow {"accept"} else {"decline"}}),
            Self::Mcp { .. } if allow => json!({"action":"accept","content":{}}),
            Self::Mcp { .. } => json!({"action":"decline"}),
            Self::Legacy if allow => json!({"decision":"approved"}),
            Self::Legacy => json!({"decision":{"denied":{"rejection":"Denied by the user"}}}),
            Self::Acp { options } => {
                // A one-shot approval must never pick an "always" option.
                let kind = if allow { "allow_once" } else { "reject_once" };
                match options
                    .iter()
                    .find(|o| o["kind"] == kind)
                    .and_then(|o| o["optionId"].as_str())
                {
                    Some(id) => json!({"outcome":{"outcome":"selected","optionId":id}}),
                    None => json!({"outcome":{"outcome":"cancelled"}}),
                }
            }
        }
    }
}

#[derive(PartialEq)]
enum Stage {
    Init,
    Auth,
    Open,
    SetModel,
    SetPolicy,
    Prompt,
    /// Codex was asked to condense the conversation. It answers at once and then works as in a turn.
    Compact,
    Streaming,
    Interrupt,
}

pub(super) struct Client {
    acp: bool,
    stage: Stage,
    seq: i64,
    prompt: Option<String>,
    init_result: Option<Value>,
    authed: bool,
    models: Vec<ModelInfo>,
    current_model: Option<String>,
    model_config: bool,
    ask: Option<AskPolicy>,
    turn_id: Option<String>,
    pending: HashMap<String, (RequestId, Approval)>,
    items: HashMap<String, Value>,
    text: HashMap<String, String>,
}

impl Client {
    pub fn new(agent: Agent) -> Self {
        Self {
            acp: agent != Agent::Codex,
            stage: Stage::Init,
            seq: 0,
            prompt: None,
            init_result: None,
            authed: false,
            models: vec![],
            current_model: None,
            model_config: false,
            ask: None,
            turn_id: None,
            pending: HashMap::new(),
            items: HashMap::new(),
            text: HashMap::new(),
        }
    }

    pub fn starting(&self) -> bool {
        matches!(self.stage, Stage::Init | Stage::Auth | Stage::Open | Stage::SetModel | Stage::SetPolicy)
            || (!self.acp && matches!(self.stage, Stage::Prompt | Stage::Compact))
    }

    /// The prompt has never reached the server. An auth, config, resume or
    /// turn error is not evidence that the CLI lacks this subcommand.
    pub fn fallback(&mut self, stderr: &str) -> Option<String> {
        let diagnostic = stderr.to_ascii_lowercase();
        if !self.acp
            && self.stage == Stage::Init
            && diagnostic.contains("app-server")
            && [
                "unrecognized",
                "unknown",
                "not found",
                "invalid subcommand",
                "unexpected argument",
                "no such command",
            ]
            .iter()
            .any(|s| diagnostic.contains(s))
        {
            return self.prompt.take();
        }
        None
    }

    fn encode(&self, mut msg: Value) -> String {
        if self.acp {
            msg["jsonrpc"] = json!("2.0");
        }
        msg.to_string()
    }

    fn request(&mut self, stage: Stage, method: &str, params: impl Serialize) -> String {
        self.stage = stage;
        self.seq += 1;
        self.encode(json!({"id":self.seq,"method":method,"params":params}))
    }

    fn pick_auth_method(&self, cfg: &Config) -> Option<String> {
        let methods = self.init_result.as_ref()?["authMethods"].as_array()?;
        let has_api_key = cfg
            .env
            .iter()
            .any(|(k, v)| k == "GEMINI_API_KEY" && !v.trim().is_empty())
            || std::env::var("GEMINI_API_KEY")
                .ok()
                .is_some_and(|v| !v.trim().is_empty());
        let preferred: &[&str] = if has_api_key {
            &["gemini-api-key", "oauth-personal"]
        } else {
            &["oauth-personal", "gemini-api-key"]
        };
        for want in preferred {
            if methods.iter().any(|m| m["id"].as_str() == Some(*want)) {
                return Some((*want).to_string());
            }
        }
        methods
            .first()
            .and_then(|m| m["id"].as_str())
            .map(str::to_owned)
    }

    pub fn begin(
        &mut self,
        cfg: &Config,
        session: Option<&str>,
        text: String,
        images: &[NamedTempFile],
    ) -> Result<String, String> {
        self.pending.clear();
        self.items.clear();
        self.text.clear();
        self.turn_id = None;
        self.prompt = Some(text);
        if self.stage != Stage::Init {
            return self.prepare_prompt(cfg, session, images);
        }
        let mut params = json!({"clientInfo":{"name":"desk","version":env!("CARGO_PKG_VERSION")}});
        if self.acp {
            params["protocolVersion"] = json!(1);
            params["clientCapabilities"] = json!({
                "fs":{"readTextFile":false,"writeTextFile":false},"terminal":false
            });
        }
        Ok(self.request(Stage::Init, "initialize", params))
    }

    fn open(
        &mut self,
        cfg: &Config,
        session: Option<&str>,
        init: &Value,
    ) -> Result<String, String> {
        if self.acp {
            if init["protocolVersion"] != 1 {
                return Err("Unsupported ACP protocol version".into());
            }
            if cfg.agent == Agent::Opencode {
                super::policy::check_opencode(init)?;
            }
            let mut servers: Vec<Value> = cfg.mcp.acp.iter().cloned().collect();
            if matches!(cfg.agent, Agent::Gemini | Agent::Opencode) {
                servers.extend(super::connectors::for_session(cfg, init)?);
            }
            let mut params = json!({"cwd":cfg.cwd,"mcpServers":servers});
            let method = if let Some(id) = session {
                params["sessionId"] = json!(id);
                let caps = &init["agentCapabilities"];
                if caps["sessionCapabilities"]["resume"].is_object() {
                    "session/resume"
                } else if caps["loadSession"] == true {
                    "session/load"
                } else {
                    return Err("This agent cannot resume an ACP session".into());
                }
            } else {
                "session/new"
            };
            return Ok(self.request(Stage::Open, method, params));
        }
        let (approval_policy, sandbox) = match cfg.permission {
            Permission::Ask => ("untrusted", "read-only"),
            Permission::Read => ("never", "read-only"),
            Permission::Edit => ("never", "workspace-write"),
            Permission::Yolo => ("never", "danger-full-access"),
        };
        let params = ThreadParams {
            thread_id: session,
            // The chat already owns its transcript. Avoid loading the entire
            // history or changing the saved model while acquiring the thread.
            exclude_turns: session.map(|_| true),
            cwd: &cfg.cwd,
            model: cfg.model.as_deref().filter(|_| session.is_none()),
            approval_policy,
            sandbox,
            approvals_reviewer: "user",
        };
        let method = if session.is_some() {
            "thread/resume"
        } else {
            "thread/start"
        };
        Ok(format!(
            "{}\n{}",
            json!({"method":"initialized"}),
            self.request(Stage::Open, method, params)
        ))
    }

    fn prepare_prompt(
        &mut self,
        cfg: &Config,
        session: Option<&str>,
        images: &[NamedTempFile],
    ) -> Result<String, String> {
        if self.acp {
            let (method, params) = self.ask.ok_or_else(super::policy::unavailable)?
                .request(session.ok_or("Missing session id")?);
            return Ok(self.request(Stage::SetPolicy, method, params));
        }
        self.send_prompt(cfg, session, images)
    }

    fn emit_models(&self, out: &mut Vec<ChatEvent>) {
        if !self.models.is_empty() {
            out.push(ChatEvent::Models { models: self.models.clone(), current: self.current_model.clone() });
        }
    }

    fn send_prompt(
        &mut self,
        cfg: &Config,
        session: Option<&str>,
        images: &[NamedTempFile],
    ) -> Result<String, String> {
        let thread_id = session.ok_or("Missing session id")?;
        let text = self.prompt.take().ok_or("Missing prompt")?;
        if self.acp {
            use base64::{Engine, engine::general_purpose::STANDARD};
            let mut prompt = vec![json!({"type":"text","text":text})];
            for file in images {
                let (_, mime, _) = super::image_type(file.path()).ok_or("Invalid image")?;
                let data = std::fs::read(file.path()).map_err(|e| e.to_string())?;
                prompt.push(json!({"type":"image","mimeType":mime,"data":STANDARD.encode(data)}));
            }
            return Ok(self.request(
                Stage::Prompt,
                "session/prompt",
                json!({"sessionId":thread_id,"prompt":prompt}),
            ));
        }
        // The app server takes no commands in a message: the model would get the word itself.
        if text.trim() == "/compact" && images.is_empty() {
            return Ok(self.request(Stage::Compact, "thread/compact/start", json!({"threadId":thread_id})));
        }
        let mut input = vec![UserInput::Text { text: &text }];
        input.extend(
            images
                .iter()
                .map(|f| UserInput::LocalImage { path: f.path() }),
        );
        Ok(self.request(
            Stage::Prompt,
            "turn/start",
            TurnStartParams {
                thread_id,
                input,
                model: cfg.model.as_deref(),
                effort: cfg.effort.as_deref(),
            },
        ))
    }

    pub fn answer(&mut self, id: &str, allow: bool, always: bool) -> Result<String, String> {
        let (wire, req) = self
            .pending
            .remove(id)
            .ok_or("Unknown or expired permission request")?;
        let mut result = req.decision(allow);
        if allow && always && matches!(req, Approval::Mcp { session: true }) {
            result["_meta"] = json!({"persist":"session"});
        }
        Ok(self.encode(json!({"id":wire,"result":result})))
    }

    pub fn interrupt(&mut self, session: &str) -> Option<String> {
        if self.acp && self.stage == Stage::Prompt {
            let mut lines = vec![
                self.encode(json!({"method":"session/cancel","params":{"sessionId":session}})),
            ];
            for (_, (id, _)) in self.pending.drain() {
                lines.push(
                    json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"cancelled"}}})
                        .to_string(),
                );
            }
            return Some(lines.join("\n"));
        }
        let params = TurnInterruptParams {
            thread_id: session,
            turn_id: self.turn_id.as_deref()?,
        };
        self.pending.clear();
        self.stage = Stage::Interrupt;
        self.seq += 1;
        Some(self.encode(json!({"id":self.seq,"method":"turn/interrupt","params":params})))
    }

    pub fn receive(
        &mut self,
        line: &str,
        cfg: &Config,
        images: &[NamedTempFile],
        turn: &mut Turn,
        out: &mut Vec<ChatEvent>,
    ) -> Result<Option<String>, String> {
        let Ok(msg) = serde_json::from_str::<Message>(line) else {
            return Ok(None);
        };
        if let Some(method) = msg.method {
            let p = &msg.params;
            let belongs = if self.acp {
                p["sessionId"].as_str() == turn.session_id.as_deref()
            } else {
                p["threadId"].as_str().is_none_or(|id| Some(id) == turn.session_id.as_deref())
                && p["turnId"]
                    .as_str()
                    .zip(self.turn_id.as_deref())
                    .is_none_or(|(a, b)| a == b)
            };
            if let Some(id) = msg.id {
                if belongs && matches!(self.stage, Stage::Prompt | Stage::Streaming) {
                    return Ok(self.approval(id, &method, p, cfg.permission, out));
                }
                if self.acp && method == "session/request_permission" {
                    return Ok(Some(self.encode(json!({
                        "id":id,"result":{"outcome":{"outcome":"cancelled"}}
                    }))));
                }
                return Ok(Some(self.encode(
                    json!({"id":id,"error":{"code":-32602,"message":"Inactive session"}}),
                )));
            }
            // session/load replays old updates before its result. Do not mix
            // them into the first live response.
            if belongs && matches!(self.stage, Stage::Prompt | Stage::Compact | Stage::Streaming | Stage::Interrupt) {
                if self.acp && method == "session/update" {
                    self.ask.ok_or_else(super::policy::unavailable)?.check_update(&p["update"])?;
                    self.update(&p["update"], out);
                } else if !self.acp {
                    self.notification(&method, p, turn, out);
                }
            }
            return Ok(None);
        }
        if msg.id != Some(RequestId::Number(self.seq)) {
            return Ok(None);
        }
        if !msg.error.is_null() {
            let code = msg.error["code"].as_i64();
            let text = msg.error["message"].as_str().unwrap_or("Agent protocol error");
            // Antigravity (`agy acp`) requires an explicit `authenticate` call before `session/new`.
            if self.acp
                && self.stage == Stage::Open
                && !self.authed
                && (code == Some(-32000) || text.to_ascii_lowercase().contains("auth"))
                && let Some(method_id) = self.pick_auth_method(cfg)
            {
                self.authed = true;
                return Ok(Some(self.request(
                    Stage::Auth,
                    "authenticate",
                    json!({ "methodId": method_id }),
                )));
            }
            let detail = match code {
                Some(code) => format!("{code}: {text}"),
                None => text.to_owned(),
            };
            return Err(if self.stage == Stage::SetPolicy {
                format!("{} {detail}", super::policy::unavailable())
            } else { detail });
        }
        let result = msg.result;
        match self.stage {
            Stage::Init => {
                self.init_result = Some(result.clone());
                self.open(cfg, turn.session_id.as_deref(), &result)
                    .map(Some)
            }
            Stage::Auth => {
                let init = self.init_result.clone().unwrap_or(Value::Null);
                self.open(cfg, turn.session_id.as_deref(), &init).map(Some)
            }
            Stage::SetModel => {
                if self.model_config && model_option(&result).and_then(|o| o["currentValue"].as_str()) != cfg.model.as_deref() {
                    return Err("The agent did not confirm the requested model".into());
                }
                self.current_model = cfg.model.clone();
                self.emit_models(out);
                self.prepare_prompt(cfg, turn.session_id.as_deref(), images).map(Some)
            }
            Stage::SetPolicy => {
                self.ask.ok_or_else(super::policy::unavailable)?.confirm(&result)?;
                self.send_prompt(cfg, turn.session_id.as_deref(), images).map(Some)
            }
            Stage::Open => {
                if self.acp {
                    self.ask = Some(AskPolicy::from_open(cfg, &result)?);
                    self.model_config = model_option(&result).is_some();
                    if let Some((list, current)) = models(&result) {
                        self.models = list;
                        self.current_model = current;
                        self.emit_models(out);
                    } else if super::is_agy(&cfg.program) {
                        return Err(tr!(
                            "Agent nie udostępnił listy modeli. Czat nie został uruchomiony.",
                            "The agent did not provide its model catalog. Chat was not started."
                        ).into());
                    }
                }
                let id = if self.acp {
                    result["sessionId"]
                        .as_str()
                        .map(str::to_owned)
                        .or_else(|| turn.session_id.clone())
                        .ok_or("Missing ACP session id")?
                } else {
                    if let Some(model) = result["model"].as_str().filter(|m| super::valid_model(m)) {
                        out.push(ChatEvent::Models { models: vec![], current: Some(model.into()) });
                    }
                    serde_json::from_value::<ThreadResponse>(result)
                        .map_err(|e| e.to_string())?
                        .thread
                        .id
                };
                if !valid_session(&id) || turn.session_id.as_ref().is_some_and(|prev| prev != &id) {
                    return Err("Invalid or mismatched session id".into());
                }
                turn.session_id = Some(id.clone());
                if let Some(model) = cfg.model.as_deref().filter(|_| self.acp) {
                    if !self.models.iter().any(|m| m.id == model) {
                        return Err(format!("{} {model}", tr!("Model niedostępny w tej sesji:", "Model unavailable in this session:")));
                    }
                    if self.current_model.as_deref() != Some(model) {
                        let (method, params) = if self.model_config {
                            ("session/set_config_option", json!({"sessionId":id,"configId":"model","value":model}))
                        } else {
                            ("session/set_model", json!({"sessionId":id,"modelId":model}))
                        };
                        return Ok(Some(self.request(Stage::SetModel, method, params)));
                    }
                }
                self.prepare_prompt(cfg, turn.session_id.as_deref(), images)
                    .map(Some)
            }
            Stage::Prompt if self.acp => {
                finish(turn, result["stopReason"] == "cancelled", out);
                Ok(None)
            }
            Stage::Prompt => {
                self.turn_id = Some(
                    serde_json::from_value::<TurnResponse>(result)
                        .map_err(|e| e.to_string())?
                        .turn
                        .id,
                );
                self.stage = Stage::Streaming;
                Ok(None)
            }
            // The answer is empty: `turn/started` tells the turn, before it or after it.
            Stage::Compact => {
                self.stage = Stage::Streaming;
                Ok(None)
            }
            Stage::Streaming => Ok(None),
            Stage::Interrupt => {
                // Some servers acknowledge the interrupt before (or without)
                // turn/completed. The next prompt still uses this connection.
                finish(turn, true, out);
                Ok(None)
            }
        }
    }

    fn approval(
        &mut self,
        wire: RequestId,
        method: &str,
        p: &Value,
        permission: Permission,
        out: &mut Vec<ChatEvent>,
    ) -> Option<String> {
        let meta = &p["_meta"];
        let mcp_tool = format!(
            "mcp__{}__{}",
            p["serverName"].as_str().unwrap_or("mcp"),
            meta["tool_name"].as_str().unwrap_or("tool")
        );
        let browser = mcp_tool == crate::browser_tool::CLI_NAME;
        let (request, tool) = match (self.acp, method) {
            // Real forms of a server cannot be filled in here: they stay unsupported.
            (false, "mcpServer/elicitation/request") if meta["codex_approval_kind"] == "mcp_tool_call" => {
                let offered = meta["persist"] == "session"
                    || meta["persist"].as_array().is_some_and(|kinds| kinds.iter().any(|kind| kind == "session"));
                (Approval::Mcp { session: browser && offered }, mcp_tool.as_str())
            }
            (false, "item/commandExecution/requestApproval") => {
                (Approval::CommandOrFile, "commandExecution")
            }
            (false, "item/fileChange/requestApproval") => (Approval::CommandOrFile, "fileChange"),
            (false, "execCommandApproval" | "applyPatchApproval") => (Approval::Legacy, method),
            (true, "session/request_permission") => (
                Approval::Acp {
                    options: p["options"].as_array().cloned().unwrap_or_default(),
                },
                p["toolCall"]["title"].as_str().unwrap_or("tool"),
            ),
            _ => {
                return Some(self.encode(
                    json!({"id":wire,"error":{"code":-32601,"message":"Unsupported request"}}),
                ));
            }
        };
        if matches!(permission, Permission::Read) {
            return Some(self.encode(json!({"id":wire,"result":request.decision(false)})));
        }
        if matches!(permission, Permission::Yolo) {
            return Some(self.encode(json!({"id":wire,"result":request.decision(true)})));
        }
        if !self.acp && matches!(permission, Permission::Edit) {
            return Some(self.encode(json!({"id":wire,"result":request.decision(false)})));
        }
        let mut details = p.clone();
        let mut always_rule = None;
        if let Approval::Mcp { session } = request {
            details = meta["tool_params"].clone();
            if browser && crate::browser_tool::only_looks(&details) {
                return Some(self.encode(json!({"id":wire,"result":request.decision(true)})));
            }
            always_rule = session.then(|| json!([{"toolName":tool}]).to_string());
        }
        let id = format!("{}:{}", self.seq, json!(wire));
        if self.pending.contains_key(&id) {
            return None;
        }
        if let Some(item) = p["itemId"].as_str().and_then(|id| self.items.get(id)) {
            details["item"] = item.clone();
        }
        self.pending.insert(id.clone(), (wire, request));
        out.push(ChatEvent::PermissionRequest {
            id,
            tool: tool.into(),
            summary: details.to_string(),
            cwd: p["cwd"].as_str().map(str::to_owned),
            always_rule,
        });
        None
    }

    fn notification(&mut self, method: &str, p: &Value, turn: &mut Turn, out: &mut Vec<ChatEvent>) {
        use ChatEvent::*;
        match method {
            "turn/started" => self.turn_id = p["turn"]["id"].as_str().map(str::to_owned),
            "turn/completed" => {
                let t = &p["turn"];
                if self.turn_id.as_deref() != t["id"].as_str() {
                    return;
                }
                if t["status"] == "failed" {
                    out.push(Error {
                        message: t["error"]["message"]
                            .as_str()
                            .unwrap_or("Turn failed")
                            .into(),
                    });
                }
                finish(turn, t["status"] == "interrupted", out);
            }
            "serverRequest/resolved" => {
                let id = format!("{}:{}", self.seq, p["requestId"]);
                if self.pending.remove(&id).is_some() {
                    out.push(PermissionCancelled { id });
                }
            }
            "item/agentMessage/delta" => {
                if let Some(text) = p["delta"].as_str() {
                    self.text
                        .entry(string(p, "itemId"))
                        .or_default()
                        .push_str(text);
                    out.push(TextDelta { text: text.into() });
                }
            }
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                out.push(ThinkingDelta {
                    text: string(p, "delta"),
                })
            }
            "item/started" | "item/completed" => {
                let item = &p["item"];
                let id = string(item, "id");
                let of_server = super::parse::mcp_name(item);
                let done = method == "item/completed";
                let (name, input, output) = match item["type"].as_str().unwrap_or_default() {
                    "agentMessage" if done => {
                        let full = string(item, "text");
                        let sent = self.text.remove(&id).unwrap_or_default();
                        let text = full.strip_prefix(&sent).unwrap_or_default();
                        if !text.is_empty() {
                            out.push(TextDelta { text: text.into() });
                        }
                        return;
                    }
                    "commandExecution" => (
                        "commandExecution",
                        &item["command"],
                        &item["aggregatedOutput"],
                    ),
                    "fileChange" => ("fileChange", &item["changes"], &item["changes"]),
                    "mcpToolCall" => (of_server.as_str(), &item["arguments"], &item["result"]),
                    "webSearch" => ("webSearch", &item["query"], &item["status"]),
                    // Asked for, or by itself when the context is almost full.
                    "contextCompaction" => {
                        out.push(if done { CompactionState::Done } else { CompactionState::Running }.into());
                        return;
                    }
                    _ => return,
                };
                if self.items.insert(id.clone(), item.clone()).is_none() {
                    out.push(ToolCall {
                        id: id.clone(),
                        name: name.into(),
                        input: super::parse::summary(input),
                        file_paths: Vec::new(),
                        recorded_at: None,
                    });
                }
                if done {
                    let ok = !matches!(
                        item["status"].as_str(),
                        Some("failed" | "declined" | "cancelled")
                    ) && item["exitCode"].as_i64().unwrap_or(0) == 0;
                    out.push(ToolResult {
                        id,
                        ok,
                        output: super::parse::summary(output),
                        file_paths: Vec::new(),
                    });
                }
            }
            "thread/tokenUsage/updated" => {
                let usage = &p["tokenUsage"];
                let last = &usage["last"];
                out.push(Usage {
                    input_tokens: last["inputTokens"].as_u64().unwrap_or(0),
                    output_tokens: last["outputTokens"].as_u64().unwrap_or(0),
                    context_used: last["totalTokens"].as_u64(),
                    context_limit: usage["modelContextWindow"].as_u64(),
                    cost_usd: None,
                });
            }
            _ => {}
        }
    }

    fn update(&mut self, u: &Value, out: &mut Vec<ChatEvent>) {
        use ChatEvent::*;
        match u["sessionUpdate"].as_str().unwrap_or_default() {
            kind @ ("agent_message_chunk" | "agent_thought_chunk") => {
                if let Some(text) = u["content"]["text"].as_str() {
                    out.push(if kind == "agent_message_chunk" {
                        TextDelta { text: text.into() }
                    } else {
                        ThinkingDelta { text: text.into() }
                    });
                }
            }
            "tool_call" | "tool_call_update" => {
                let id = string(u, "toolCallId");
                if self.items.insert(id.clone(), u.clone()).is_none() {
                    out.push(ToolCall {
                        id: id.clone(),
                        name: string(u, "title"),
                        input: super::parse::summary(&u["rawInput"]),
                        file_paths: Vec::new(),
                        recorded_at: None,
                    });
                }
                if matches!(u["status"].as_str(), Some("completed" | "failed")) {
                    let output = u.get("rawOutput").unwrap_or(&u["content"]);
                    out.push(ToolResult {
                        id,
                        ok: u["status"] == "completed",
                        output: super::parse::summary(output),
                        file_paths: Vec::new(),
                    });
                }
            }
            _ => {}
        }
    }
}

fn string(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().into()
}

fn finish(turn: &mut Turn, interrupted: bool, out: &mut Vec<ChatEvent>) {
    turn.done = true;
    out.push(ChatEvent::TurnEnd {
        session_id: turn.session_id.clone(),
        interrupted,
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The question Codex 0.177.1 sends before a tool of an MCP server.
    fn question(server: &str, tool: &str, params: Value) -> Value {
        json!({
            "threadId": "t", "turnId": "u", "serverName": server, "mode": "form",
            "message": format!("Allow the {server} MCP server to run tool \"{tool}\"?"),
            "requestedSchema": {"type": "object", "properties": {}},
            "_meta": {
                "codex_approval_kind": "mcp_tool_call", "persist": ["session", "always"],
                "tool_name": tool, "tool_params": params
            }
        })
    }

    fn ask(client: &mut Client, id: i64, params: &Value, permission: Permission) -> (Option<Value>, Vec<ChatEvent>) {
        let mut out = Vec::new();
        let reply = client.approval(RequestId::Number(id), "mcpServer/elicitation/request", params, permission, &mut out);
        (reply.map(|line| serde_json::from_str(&line).unwrap()), out)
    }

    #[test]
    fn codex_asks_for_tools_of_mcp_servers_and_the_person_answers() {
        let mut client = Client::new(Agent::Codex);
        let question = question("files", "write", json!({"path": "a.txt"}));
        let (reply, events) = ask(&mut client, 7, &question, Permission::Ask);
        assert!(reply.is_none(), "it waits for the person");
        let ChatEvent::PermissionRequest { id, tool, summary, always_rule, .. } = &events[0] else { panic!() };
        assert_eq!((tool.as_str(), summary.as_str()), ("mcp__files__write", r#"{"path":"a.txt"}"#));
        assert!(always_rule.is_none(), "never a rule for a whole tool of another server");
        let answer: Value = serde_json::from_str(&client.answer(id, true, true).unwrap()).unwrap();
        assert_eq!(answer, json!({"id": 7, "result": {"action": "accept", "content": {}}}));
        assert!(client.answer(id, true, false).is_err(), "one answer only");

        let (_, events) = ask(&mut client, 8, &question, Permission::Ask);
        let ChatEvent::PermissionRequest { id, .. } = &events[0] else { panic!() };
        let answer: Value = serde_json::from_str(&client.answer(id, false, false).unwrap()).unwrap();
        assert_eq!(answer["result"], json!({"action": "decline"}));
        assert_eq!(ask(&mut client, 9, &question, Permission::Read).0.unwrap()["result"]["action"], "decline");
        assert_eq!(ask(&mut client, 9, &question, Permission::Yolo).0.unwrap()["result"]["action"], "accept");
    }

    #[test]
    fn codex_looks_at_the_open_page_without_a_question_and_acts_on_it_with_one() {
        let mut client = Client::new(Agent::Codex);
        let (reply, events) = ask(&mut client, 1, &question("desk", "browser", json!({"action": "read"})), Permission::Ask);
        assert!(events.is_empty());
        assert_eq!(reply.unwrap()["result"]["action"], "accept");
        let click = question("desk", "browser", json!({"action": "click", "text": "Kup"}));
        let (reply, events) = ask(&mut client, 2, &click, Permission::Ask);
        assert!(reply.is_none());
        let ChatEvent::PermissionRequest { id, always_rule, .. } = &events[0] else { panic!() };
        assert_eq!(always_rule.as_deref(), Some(r#"[{"toolName":"mcp__desk__browser"}]"#));
        let answer: Value = serde_json::from_str(&client.answer(id, true, true).unwrap()).unwrap();
        assert_eq!(answer["result"]["_meta"], json!({"persist": "session"}));
    }

    #[test]
    fn a_form_of_a_server_is_not_taken_for_an_approval() {
        let mut client = Client::new(Agent::Codex);
        let form = json!({"threadId": "t", "serverName": "files", "mode": "form", "message": "Your name?", "requestedSchema": {}, "_meta": null});
        let (reply, events) = ask(&mut client, 1, &form, Permission::Yolo);
        assert!(events.is_empty());
        assert_eq!(reply.unwrap()["error"]["code"], -32601);
    }
}
