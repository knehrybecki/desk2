//! Line-delimited stdio. One outstanding client request during startup, then
//! one prompt at a time. Server request ids are a separate namespace.
use super::{Agent, ChatEvent, CompactionState, Config, ModelInfo, Permission, ask, changes, parse::Turn, policy::AskPolicy, short, valid_session};
use crate::brake::consent::Consents;
use crate::brake::hook::{self, Mode};
use crate::brake::{Hit, Stop};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Instant;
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
        let available: std::collections::HashSet<&str> = result["models"]["availableModels"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m["modelId"].as_str())
            .collect();
        let raw: Vec<(String, String)> = model["options"]
            .as_array()?
            .iter()
            .filter_map(|row| {
                let id = row["value"].as_str().filter(|id| super::valid_model(id))?;
                Some((id.into(), row["name"].as_str().unwrap_or(id).into()))
            })
            .collect();
        if raw.is_empty() {
            return None;
        }
        let any_suffixed = raw.iter().any(|(id, _)| {
            super::EFFORTS
                .iter()
                .any(|e| available.contains(format!("{id}-{e}").as_str()))
        });
        let fallback_thoughts = thought_config(result).map(|(_, values, _)| values).unwrap_or_default();
        let list = raw
            .into_iter()
            .map(|(id, name)| {
                let efforts = if any_suffixed {
                    super::EFFORTS
                        .iter()
                        .filter(|e| available.contains(format!("{id}-{e}").as_str()))
                        .map(|e| (*e).to_owned())
                        .collect()
                } else {
                    fallback_thoughts.clone()
                };
                ModelInfo { id, name, efforts }
            })
            .collect();
        return Some((list, model["currentValue"].as_str().map(str::to_owned)));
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
                efforts: vec![],
            })
        })
        .collect();
    (!list.is_empty()).then(|| (list, state["currentModelId"].as_str().map(str::to_owned)))
}

fn model_option(result: &Value) -> Option<&Value> {
    result["configOptions"].as_array()?.iter().find(|row| row["id"] == "model" && row["type"] == "select")
}

fn thought_option(result: &Value) -> Option<&Value> {
    result["configOptions"].as_array()?.iter().find(|row| {
        row["type"] == "select"
            && (row["id"] == "thought_level" || row["category"] == "thought_level")
    })
}

fn thought_config(result: &Value) -> Option<(String, Vec<String>, Option<String>)> {
    let option = thought_option(result)?;
    let id = option["id"].as_str().filter(|s| !s.is_empty())?.to_owned();
    let values: Vec<String> = option["options"]
        .as_array()?
        .iter()
        .filter_map(|o| o["value"].as_str())
        .filter(|v| super::EFFORTS.contains(v))
        .map(str::to_owned)
        .collect();
    if values.is_empty() {
        return None;
    }
    let current = option["currentValue"].as_str().map(str::to_owned);
    Some((id, values, current))
}

enum Approval {
    CommandOrFile { braked: Vec<Hit> },
    /// Codex asks for a tool of an MCP server with an empty form. `session`: it may stay allowed.
    Mcp { session: bool, braked: Vec<Hit> },
    Legacy { braked: Vec<Hit> },
    /// `braked`: what the safety brake stopped in the step, and which step it is.
    Acp { options: Vec<Value>, step: String, braked: Vec<Hit> },
    /// An ACP agent asks the person: a form that only the person fills in.
    Question(ask::Form),
}

impl Approval {
    fn braked(&self) -> &[Hit] {
        match self {
            Self::CommandOrFile { braked }
            | Self::Mcp { braked, .. }
            | Self::Legacy { braked }
            | Self::Acp { braked, .. } => braked,
            Self::Question(_) => &[],
        }
    }

    fn braked_mut(&mut self) -> Option<&mut Vec<Hit>> {
        match self {
            Self::CommandOrFile { braked }
            | Self::Mcp { braked, .. }
            | Self::Legacy { braked }
            | Self::Acp { braked, .. } => Some(braked),
            Self::Question(_) => None,
        }
    }

    fn decision(&self, allow: bool) -> Value {
        match self {
            Self::CommandOrFile { .. } => json!({"decision": if allow {"accept"} else {"decline"}}),
            Self::Mcp { .. } if allow => json!({"action":"accept","content":{}}),
            Self::Mcp { .. } => json!({"action":"decline"}),
            Self::Legacy { .. } if allow => json!({"decision":"approved"}),
            Self::Legacy { .. } => json!({"decision":{"denied":{"rejection":"Denied by the user"}}}),
            Self::Acp { options, .. } => {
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
            // A yes without the answers is none: `answer` refuses it before it comes here.
            Self::Question(_) => json!({"action":"decline"}),
        }
    }

    /// What an ACP agent is told about a request that a stop leaves without an answer.
    fn cancelled(&self) -> Value {
        match self {
            Self::Question(_) => json!({"action":"cancel"}),
            _ => json!({"outcome":{"outcome":"cancelled"}}),
        }
    }

    fn decision_yolo(&self) -> Value {
        match self {
            Self::Acp { options, .. } => {
                let pick = |kind: &str| {
                    options
                        .iter()
                        .find(|o| o["kind"] == kind)
                        .and_then(|o| o["optionId"].as_str())
                };
                let id = pick("allow_once")
                    .or_else(|| pick("allow_always"))
                    .or_else(|| {
                        options
                            .iter()
                            .find(|o| o["kind"].as_str().is_some_and(|k| k.starts_with("allow")))
                            .and_then(|o| o["optionId"].as_str())
                    });
                match id {
                    Some(id) => json!({"outcome":{"outcome":"selected","optionId":id}}),
                    None => json!({"outcome":{"outcome":"cancelled"}}),
                }
            }
            _ => self.decision(true),
        }
    }
}

#[derive(PartialEq)]
enum Stage {
    Init,
    Auth,
    Open,
    SetModel,
    SetEffort,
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
    thought_config: Option<(String, Vec<String>, Option<String>)>,
    ask: Option<AskPolicy>,
    turn_id: Option<String>,
    pending: HashMap<String, (RequestId, Approval)>,
    items: HashMap<String, Value>,
    /// What ACP steps change in files: some agents tell it before the end of the step only.
    changes: HashMap<String, Vec<changes::FileChange>>,
    text: HashMap<String, String>,
    /// The folder of the session, when the safety brake looks at the steps of this agent.
    guarded: Option<PathBuf>,
    #[cfg(test)]
    brake_runtime: Option<PathBuf>,
    /// What the person has just allowed in a step. OpenCode asks twice about one that leaves the project.
    passed: HashMap<String, Vec<Hit>>,
    /// Desk's own MCP server is attached to this process.
    desk_mcp: bool,
    /// This chat session is an active member of a Desk swarm.
    in_swarm: bool,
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
            thought_config: None,
            ask: None,
            turn_id: None,
            pending: HashMap::new(),
            items: HashMap::new(),
            changes: HashMap::new(),
            text: HashMap::new(),
            guarded: None,
            #[cfg(test)]
            brake_runtime: None,
            passed: HashMap::new(),
            desk_mcp: false,
            in_swarm: false,
        }
    }

    pub fn set_desk_mcp(&mut self, desk_mcp: bool, in_swarm: bool) {
        self.desk_mcp = desk_mcp;
        self.in_swarm = in_swarm;
    }

    pub fn starting(&self) -> bool {
        matches!(self.stage, Stage::Init | Stage::Auth | Stage::Open | Stage::SetModel | Stage::SetEffort | Stage::SetPolicy)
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
        self.changes.clear();
        self.text.clear();
        self.passed.clear();
        self.guarded = super::policy::braked(cfg).then(|| cfg.cwd.clone());
        self.turn_id = None;
        self.prompt = Some(text);
        if self.stage != Stage::Init {
            return self.prepare_prompt(cfg, session, images);
        }
        let mut params = json!({"clientInfo":{"name":"desk","version":env!("CARGO_PKG_VERSION")}});
        if self.acp {
            params["protocolVersion"] = json!(1);
            // Without `elicitation` Antigravity writes its questions as text and ends the answer,
            // and Mistral Vibe does not ask at all.
            params["clientCapabilities"] = json!({
                "fs":{"readTextFile":false,"writeTextFile":false},"terminal":false,
                "elicitation":{"form":{}}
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
            // An agent that cannot reach a server over HTTP refuses the whole session.
            let reaches = cfg.agent == Agent::Gemini || init["agentCapabilities"]["mcpCapabilities"]["http"] == true;
            let mut servers: Vec<Value> = cfg.mcp.acp.iter().filter(|_| reaches).cloned().collect();
            // The others read their own settings, where a connection stands only when the person gave it to them.
            if cfg.agent == Agent::Opencode {
                servers.extend(super::connectors::for_session(cfg, init)?);
            } else {
                let agent = match (&cfg.acp, cfg.agent) {
                    (Some(acp), _) => acp.id.as_str(),
                    (None, Agent::Gemini) if super::is_agy(&cfg.program) => "agy",
                    _ => "gemini",
                };
                crate::accounts::skills_hub::share::check_turned_off(&crate::env::support_dir(), &crate::env::home(), &cfg.cwd, agent, &cfg.disabled_mcp)?;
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
            // With the safety brake active, Codex must route untrusted commands, file changes and MCP calls
            // through Desk: safe steps get immediate one-shot approval, while brake hits pause on a card.
            Permission::Yolo if self.guarded.is_some() => ("untrusted", "danger-full-access"),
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

    fn prepare_effort_or_prompt(
        &mut self,
        cfg: &Config,
        session: Option<&str>,
        images: &[NamedTempFile],
    ) -> Result<String, String> {
        if self.acp
            && let Some(effort) = cfg.effort.as_deref()
            && let Some((config_id, values, current)) = &self.thought_config
            && values.iter().any(|v| v == effort)
            && current.as_deref() != Some(effort)
        {
            let id = session.ok_or("Missing session id")?;
            let config_id = config_id.clone();
            return Ok(self.request(
                Stage::SetEffort,
                "session/set_config_option",
                json!({"sessionId": id, "configId": config_id, "value": effort}),
            ));
        }
        self.prepare_prompt(cfg, session, images)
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

    /// The answers of the person to the agent's questions, by the text of each question.
    pub fn answer_question(&mut self, id: &str, answers: &serde_json::Map<String, Value>) -> Result<String, String> {
        let Some((wire, Approval::Question(form))) = self.pending.get(id) else {
            return Err("Unknown or expired permission request".into());
        };
        let line = self.encode(json!({"id":wire,"result":{"action":"accept","content":form.content(answers)}}));
        self.pending.remove(id);
        Ok(line)
    }

    pub fn answer(&mut self, id: &str, allow: bool, always: bool) -> Result<String, String> {
        if allow && matches!(self.pending.get(id), Some((_, Approval::Question(_)))) {
            return Err("A question of the agent needs an answer".into());
        }
        let (wire, req) = self
            .pending
            .remove(id)
            .ok_or("Unknown or expired permission request")?;
        if let Approval::Acp { step, braked, .. } = &req
            && allow
            && !braked.is_empty()
            // After the question about the command itself comes no other.
            && self.items.get(step).is_some_and(|told| told["kind"] != "execute")
        {
            self.passed.insert(step.clone(), braked.clone());
        }
        let mut result = req.decision(allow);
        if allow && always && matches!(&req, Approval::Mcp { session: true, braked } if braked.is_empty()) {
            result["_meta"] = json!({"persist":"session"});
        }
        Ok(self.encode(json!({"id":wire,"result":result})))
    }

    /// What the safety brake stopped in a request.
    pub fn braked(&self, id: &str) -> &[Hit] {
        self.pending.get(id).map_or(&[], |(_, req)| req.braked())
    }

    /// Answers what the safety brake stopped, when no person has to: it was allowed before, or `nobody` can answer now.
    /// Gives the answer and what stays undone.
    pub fn brake(&mut self, events: &mut Vec<ChatEvent>, nobody: Option<Mode>, consents: &mut Consents) -> Option<(String, Vec<Hit>)> {
        let (at, id, hits) = events.iter().enumerate().find_map(|(at, event)| match event {
            ChatEvent::PermissionRequest { id, brake, .. } if !brake.is_empty() => Some((at, id.clone(), brake.clone())),
            _ => None,
        })?;
        let covered = consents.cover(&hits, Instant::now());
        if !covered && nobody.is_none() {
            return None;
        }
        let answer = self.answer(&id, covered, false).ok()?;
        events.remove(at);
        Some((answer, if covered { Vec::new() } else { hits }))
    }

    /// Refuses what still waits with the safety brake: the requests, the lines for the agent, and what stays undone.
    pub fn refuse_braked(&mut self) -> Vec<(String, String, Vec<Hit>)> {
        let waiting: Vec<String> = self.pending.keys().filter(|id| !self.braked(id).is_empty()).cloned().collect();
        waiting
            .into_iter()
            .filter_map(|id| {
                let hits = self.braked(&id).to_vec();
                let line = self.answer(&id, false, false).ok()?;
                Some((id, line, hits))
            })
            .collect()
    }

    fn runtime_dir(&self) -> PathBuf {
        #[cfg(test)]
        if let Some(dir) = &self.brake_runtime {
            return dir.clone();
        }
        crate::env::runtime_dir(&crate::env::support_dir())
    }

    /// What the safety brake says to a step. `before`: what the step was called with, as told before this question.
    fn look(&self, call: &Value, before: &Value) -> Option<Stop> {
        let folder = self.guarded.as_ref()?;
        let mut input = before.as_object().cloned().unwrap_or_default();
        input.extend(call["rawInput"].as_object().cloned().unwrap_or_default());
        let step = self.items.get(&string(call, "toolCallId")).unwrap_or(call);
        crate::brake::acp::check(step, &input.into(), hook::place(&self.runtime_dir(), folder, folder))
    }

    /// What the safety brake says to a Codex approval request.
    fn look_codex(&self, method: &str, p: &Value, mcp_tool: &str) -> Option<Stop> {
        let folder = self.guarded.as_ref()?;
        let item = p["itemId"]
            .as_str()
            .or_else(|| p["callId"].as_str())
            .and_then(|id| self.items.get(id));
        crate::brake::codex::check(method, p, item, mcp_tool, hook::place(&self.runtime_dir(), folder, folder))
    }

    pub fn interrupt(&mut self, session: &str) -> Option<String> {
        if self.acp && self.stage == Stage::Prompt {
            let mut lines = vec![
                self.encode(json!({"method":"session/cancel","params":{"sessionId":session}})),
            ];
            for (_, (id, request)) in self.pending.drain() {
                lines.push(json!({"jsonrpc":"2.0","id":id,"result":request.cancelled()}).to_string());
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
                if let Some(tc) = thought_config(&result) {
                    self.thought_config = Some(tc);
                }
                self.current_model = cfg.model.clone();
                self.emit_models(out);
                self.prepare_effort_or_prompt(cfg, turn.session_id.as_deref(), images).map(Some)
            }
            Stage::SetEffort => {
                if let Some(option) = thought_option(&result) {
                    if option["currentValue"].as_str() != cfg.effort.as_deref() {
                        return Err("The agent did not confirm the requested effort".into());
                    }
                    if let Some(tc) = thought_config(&result) {
                        self.thought_config = Some(tc);
                    }
                }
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
                    self.thought_config = thought_config(&result);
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
                self.prepare_effort_or_prompt(cfg, turn.session_id.as_deref(), images)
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
        let step = string(&p["toolCall"], "toolCallId");
        let before = self.items.get(&step).map(|told| told["rawInput"].clone()).unwrap_or_default();
        let told = self.items.get(&step).and_then(|told| named_before(&p["toolCall"], told));
        if self.acp && method == "session/request_permission" {
            // For some agents this is the first word about the step, and the only one about what it changes.
            self.step(&p["toolCall"], out);
        }
        // A question is not a permission: no mode answers it for the person, YOLO neither.
        if self.acp && method == "elicitation/create"
            && let Some(form) = ask::Form::parse(p)
        {
            let id = format!("{}:{}", self.seq, json!(wire));
            if !self.pending.contains_key(&id) {
                let summary = form.questions().to_string();
                self.pending.insert(id.clone(), (wire, Approval::Question(form)));
                out.push(ChatEvent::PermissionRequest { id, tool: "ask_question".into(), summary, cwd: None, always_rule: None, brake: Vec::new() });
            }
            return None;
        }
        let meta = &p["_meta"];
        let mcp_tool = format!(
            "mcp__{}__{}",
            p["serverName"].as_str().unwrap_or("mcp"),
            meta["tool_name"].as_str().unwrap_or("tool")
        );
        let browser = mcp_tool == crate::browser_tool::CLI_NAME;
        let (mut request, tool) = match (self.acp, method) {
            // Real forms of a server cannot be filled in here: they stay unsupported.
            (false, "mcpServer/elicitation/request") if meta["codex_approval_kind"] == "mcp_tool_call" => {
                let offered = meta["persist"] == "session"
                    || meta["persist"].as_array().is_some_and(|kinds| kinds.iter().any(|kind| kind == "session"));
                (Approval::Mcp { session: browser && offered, braked: Vec::new() }, mcp_tool.as_str())
            }
            (false, "item/commandExecution/requestApproval") => {
                (Approval::CommandOrFile { braked: Vec::new() }, "commandExecution")
            }
            (false, "item/fileChange/requestApproval") => (Approval::CommandOrFile { braked: Vec::new() }, "fileChange"),
            (false, "execCommandApproval" | "applyPatchApproval") => (Approval::Legacy { braked: Vec::new() }, method),
            (true, "session/request_permission") => (
                Approval::Acp {
                    options: p["options"].as_array().cloned().unwrap_or_default(),
                    step: step.clone(),
                    braked: Vec::new(),
                },
                match &told {
                    Some((name, _)) => name.as_str(),
                    // Nobody can say with certainty what it is, so the card says so and shows the whole request.
                    None => p["toolCall"]["title"].as_str().filter(|title| !title.trim().is_empty())
                        .unwrap_or_else(|| tr!("krok, którego agent nie nazwał", "a step that the agent did not name")),
                },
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
        let mut brake = Vec::new();
        let stop = match &request {
            Approval::Acp { .. } => self.look(&p["toolCall"], &before),
            Approval::CommandOrFile { .. } | Approval::Legacy { .. } | Approval::Mcp { .. } => {
                self.look_codex(method, p, mcp_tool.as_str())
            }
            Approval::Question(_) => None,
        };
        match stop {
            None => {}
            Some(Stop::Refuse(_)) => return Some(self.encode(json!({"id":wire,"result":request.decision(false)}))),
            Some(Stop::Ask(hits)) => {
                if matches!(request, Approval::Acp { .. })
                    && self.passed.get(&step).is_some_and(|passed| hits.iter().all(|hit| passed.contains(hit)))
                {
                    self.passed.remove(&step);
                    return Some(self.encode(json!({"id":wire,"result":request.decision(true)})));
                }
                if let Some(braked) = request.braked_mut() {
                    braked.clone_from(&hits);
                }
                brake = hits;
            }
        }
        if matches!(permission, Permission::Yolo) && brake.is_empty() {
            return Some(self.encode(json!({"id":wire,"result":request.decision_yolo()})));
        }
        if self.desk_mcp && brake.is_empty() {
            let desk_tool = match &request {
                Approval::Mcp { .. } => Some(tool.to_string()),
                Approval::Acp { .. } => acp_desk_mcp_tool(&p["toolCall"]),
                _ => None,
            };
            if desk_tool.as_deref().is_some_and(|name| super::parse::is_desk_gated_tool(name, self.in_swarm)) {
                return Some(self.encode(json!({"id":wire,"result":request.decision(true)})));
            }
        }
        if !self.acp && matches!(permission, Permission::Edit) {
            return Some(self.encode(json!({"id":wire,"result":request.decision(false)})));
        }
        let mut details = told.as_ref().map_or_else(|| p.clone(), |(_, call)| {
            // A tool of a server is its name and what it is called with. Of another step the request says what the step told.
            if tool.starts_with("mcp__") && call["rawInput"].is_object() { return call["rawInput"].clone(); }
            let mut whole = p.clone();
            whole["toolCall"] = call.clone();
            whole
        });
        let mut always_rule = None;
        if let Approval::Mcp { session, .. } = &request {
            details = meta["tool_params"].clone();
            if browser && brake.is_empty() && crate::browser_tool::only_looks(&details) {
                return Some(self.encode(json!({"id":wire,"result":request.decision(true)})));
            }
            always_rule = (*session && brake.is_empty()).then(|| json!([{"toolName":tool}]).to_string());
        }
        let id = format!("{}:{}", self.seq, json!(wire));
        if self.pending.contains_key(&id) {
            return None;
        }
        let item = p["itemId"].as_str().and_then(|id| self.items.get(id));
        if let Some(item) = item {
            details["item"] = item.clone();
        }
        let cwd = p["cwd"]
            .as_str()
            .or_else(|| item.and_then(|i| i["cwd"].as_str()))
            .map(str::to_owned);
        self.pending.insert(id.clone(), (wire, request));
        out.push(ChatEvent::PermissionRequest {
            id,
            tool: tool.into(),
            summary: details.to_string(),
            cwd,
            always_rule,
            brake,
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
            "item/reasoning/summaryPartAdded" if p["summaryIndex"].as_u64().is_some_and(|n| n > 0) => {
                out.push(ThinkingDelta { text: "\n\n".into() });
            }
            "turn/plan/updated" => out.push(Plan { steps: super::PlanStep::list(&p["plan"]) }),
            "item/started" | "item/completed" => {
                let item = &p["item"];
                let id = string(item, "id");
                let done = method == "item/completed";
                let changes = changes::codex(&item["changes"]);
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
                    "commandExecution" => ("commandExecution".into(), short::input(&item["command"]), short::answer(&item["aggregatedOutput"])),
                    "fileChange" => ("fileChange".into(), short::input(&changes::names(&changes)), String::new()),
                    "mcpToolCall" => {
                        let said = item.pointer("/error/message").or_else(|| item.pointer("/result/content"));
                        (super::parse::mcp_name(item), short::input(&item["arguments"]), short::answer(said.unwrap_or(&item["result"])))
                    }
                    "dynamicToolCall" => (string(item, "tool"), short::input(&item["arguments"]), short::answer(&item["contentItems"])),
                    "webSearch" => {
                        let step = super::parse::web_step(item);
                        if step.is_null() && !done { return; }
                        ("webSearch".into(), short::input(&step), String::new())
                    }
                    "imageView" => ("view_image".into(), short::input(&json!({"path":item["path"]})), String::new()),
                    "imageGeneration" => (
                        "image_generation".into(),
                        short::input(&json!({"prompt":item["revisedPrompt"],"path":item["savedPath"]})),
                        string(item, "savedPath"),
                    ),
                    "collabAgentToolCall" => return super::parse::codex_collab(turn, item, done, out),
                    // The thoughts are mostly not told, only when they begin and end.
                    "reasoning" => return out.push(ThinkingDelta { text: String::new() }),
                    // Asked for, or by itself when the context is almost full.
                    "contextCompaction" => {
                        out.push(if done { CompactionState::Done } else { CompactionState::Running }.into());
                        return;
                    }
                    _ => return,
                };
                let file_paths = crate::file_panel::tool_paths(&name, &item["changes"]);
                if self.items.insert(id.clone(), item.clone()).is_none() {
                    out.push(ToolCall {
                        id: id.clone(),
                        name,
                        input,
                        recorded_at: (!file_paths.is_empty()).then(crate::file_panel::now_ms).flatten(),
                        file_paths: file_paths.clone(),
                        parent: None,
                        changes: changes.clone(),
                    });
                }
                if done {
                    let ok = !matches!(item["status"].as_str(), Some("failed" | "declined" | "cancelled"))
                        && item["success"] != false
                        && item["exitCode"].as_i64().unwrap_or(0) == 0;
                    let (file_paths, changes) = if ok { (file_paths, changes) } else { Default::default() };
                    out.push(ToolResult { id, ok, output, file_paths, changes, ms: item["durationMs"].as_u64() });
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
            "tool_call" | "tool_call_update" => self.step(u, out),
            "plan" => out.push(Plan { steps: super::PlanStep::list(&u["entries"]) }),
            _ => {}
        }
    }

    /// What an ACP agent tells about a step, in an update or in its request for permission: only what is new.
    fn step(&mut self, told: &Value, out: &mut Vec<ChatEvent>) {
        let id = string(told, "toolCallId");
        if id.is_empty() {
            return;
        }
        let first = !self.items.contains_key(&id);
        let step = self.items.entry(id.clone()).or_insert_with(|| json!({}));
        for (key, value) in told.as_object().into_iter().flatten().filter(|(_, value)| !value.is_null()) {
            step[key.as_str()] = value.clone();
        }
        // Some tell a change only when they ask for permission: the last content is then an empty one.
        let found = changes::acp(&step["content"], &step["rawInput"]);
        if !found.is_empty() {
            self.changes.insert(id.clone(), found);
        }
        if first {
            let (name, input) = acp_tool(step);
            let changes = self.changes.get(&id).cloned().unwrap_or_default();
            out.push(ChatEvent::ToolCall {
                id: id.clone(),
                input: short::input(&input),
                file_paths: Vec::new(),
                recorded_at: (name == "Edit").then(crate::file_panel::now_ms).flatten(),
                name,
                parent: None,
                changes,
            });
        }
        if matches!(told["status"].as_str(), Some("completed" | "failed")) {
            let ok = told["status"] == "completed";
            let changes = self.changes.remove(&id).filter(|_| ok).unwrap_or_default();
            let file_paths = changes.iter().map(|change| change.path.clone()).collect();
            out.push(ChatEvent::ToolResult { id, ok, output: acp_output(step), file_paths, changes, ms: None });
        }
    }
}

/// Vibe asks for a permission with the number of the step alone. What it is stands in the step it told just before: its
/// name for the card, and the whole step. Nothing when the request names itself, when the step has ended (a number can come
/// again), or when the step had no name either.
fn named_before(call: &Value, told: &Value) -> Option<(String, Value)> {
    if ["title", "rawInput", "kind"].iter().any(|key| !call[*key].is_null()) || matches!(told["status"].as_str(), Some("completed" | "failed")) {
        return None;
    }
    // `mcp_<server>.<tool>`: Vibe lets no dot into the name of a server, so the first one ends it.
    let of_server = told["_meta"]["tool_name"].as_str().and_then(|name| name.strip_prefix("mcp_")?.split_once('.'))
        .filter(|(server, tool)| !server.is_empty() && !tool.is_empty() && told["rawInput"].is_object());
    let name = match of_server {
        Some((server, tool)) => format!("mcp__{server}__{tool}"),
        None => told["title"].as_str().filter(|title| !title.trim().is_empty())?.to_string(),
    };
    let mut step = call.clone();
    for key in ["title", "kind", "rawInput", "locations", "content"] {
        if !told[key].is_null() { step[key] = told[key].clone(); }
    }
    Some((name, step))
}

/// Canonical `mcp__desk__<tool>` name when an ACP tool call targets Desk's MCP server.
fn acp_desk_mcp_tool(step: &Value) -> Option<String> {
    let raw = step.pointer("/_meta/tool_name")
        .and_then(Value::as_str)
        .or_else(|| step["title"].as_str())?
        .trim();
    if raw.starts_with("mcp__desk__") {
        return Some(raw.to_string());
    }
    raw.strip_prefix("mcp_desk_")
        .or_else(|| raw.strip_prefix("desk:"))
        .filter(|name| !name.is_empty())
        .map(|name| format!("mcp__desk__{name}"))
}

/// ACP gives a step a title for people and a kind. The page knows the tools by Claude's names.
fn acp_tool(step: &Value) -> (String, Value) {
    let title = string(step, "title");
    let name = match step["kind"].as_str() {
        Some("read") => "Read",
        Some("edit") => "Edit",
        Some("search") => "Grep",
        Some("execute") => "Bash",
        Some("fetch") => "WebFetch",
        _ => return (title, step["rawInput"].clone()),
    };
    let mut input = step["rawInput"].as_object().cloned().unwrap_or_default();
    if let Some(path) = step["locations"][0]["path"].as_str() {
        input.entry("path").or_insert(path.into());
    }
    input.entry("title").or_insert(title.into());
    (name.into(), input.into())
}

/// What a step answered: the agent's own words before the raw answer of its tool.
fn acp_output(step: &Value) -> String {
    let parts = step["content"].as_array().map(Vec::as_slice).unwrap_or_default();
    let said: Vec<Value> = parts.iter().filter(|part| part["type"] == "content").map(|part| part["content"].clone()).collect();
    match &step["rawOutput"] {
        _ if !said.is_empty() => short::answer(&Value::Array(said)),
        Value::Object(raw) => short::answer(raw.get("output").filter(|output| output.is_string()).unwrap_or(&step["rawOutput"])),
        raw => short::answer(raw),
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
    fn codex_allows_workflow_guide_and_draft_without_prompt_when_desk_mcp_attached() {
        let mut client = Client::new(Agent::Codex);
        client.set_desk_mcp(true, false);
        for tool in ["workflow_guide", "workflow_draft"] {
            for perm in [Permission::Ask, Permission::Edit] {
                let (reply, events) = ask(&mut client, 10, &question("desk", tool, json!({})), perm);
                assert!(events.is_empty(), "{tool} must not prompt in {perm:?}");
                assert_eq!(reply.unwrap()["result"]["action"], "accept");
            }
        }
        // workflow_start still requires owner approval.
        let (reply, events) = ask(&mut client, 11, &question("desk", "workflow_start", json!({"id": "x"})), Permission::Ask);
        assert!(reply.is_none());
        assert_eq!(events.len(), 1);
    }

    fn json_of(events: &[ChatEvent]) -> Vec<Value> {
        events.iter().map(|event| serde_json::to_value(event).unwrap()).collect()
    }

    fn notices(client: &mut Client, turn: &mut Turn, method: &str, params: &[Value]) -> Vec<Value> {
        let mut out = Vec::new();
        params.iter().for_each(|params| client.notification(method, params, turn, &mut out));
        json_of(&out)
    }

    /// Items as Codex 0.177.1 sends them.
    #[test]
    fn codex_tells_its_changes_times_thoughts_and_plan() {
        let (mut client, mut turn) = (Client::new(Agent::Codex), Turn::default());
        let change = |status: &str| json!({"item":{"type":"fileChange","id":status,"status":status,
            "changes":[{"path":"/app/a.ts","kind":{"type":"update","move_path":null},"diff":"@@ -3 +3 @@\n-a\n+b\n"}]}});
        let events = notices(&mut client, &mut turn, "item/started", &[change("completed")]);
        assert_eq!(events[0]["input"], r#"[{"kind":"update","path":"/app/a.ts"}]"#);
        assert_eq!((&events[0]["filePaths"], &events[0]["changes"][0]["hunks"][0]["old"]), (&json!(["/app/a.ts"]), &json!(3)));
        let events = notices(&mut client, &mut turn, "item/completed", &[change("completed"), change("declined")]);
        assert_eq!((&events[0]["changes"][0]["added"], &events[0]["output"]), (&json!(1), &json!("")));
        assert_eq!((&events[2]["ok"], &events[2]["changes"], &events[2]["filePaths"]), (&json!(false), &Value::Null, &Value::Null));

        let events = notices(&mut client, &mut turn, "item/completed", &[
            json!({"item":{"type":"commandExecution","id":"c","command":"pnpm test","aggregatedOutput":"ok","exitCode":0,"status":"completed","durationMs":3100}}),
            json!({"item":{"type":"mcpToolCall","id":"m","server":"files","tool":"read","arguments":{},"status":"failed","result":null,"error":{"message":"no such file"}}}),
        ]);
        assert_eq!((&events[1]["ms"], &events[1]["output"]), (&json!(3100), &json!("ok")));
        assert_eq!((&events[3]["ok"], &events[3]["output"]), (&json!(false), &json!("no such file")));

        let thinking = json!({"item":{"type":"reasoning","id":"r","summary":[],"content":[]}});
        assert_eq!(notices(&mut client, &mut turn, "item/started", std::slice::from_ref(&thinking)), [json!({"type":"thinking_delta","text":""})]);
        let parts = [json!({"itemId":"r","summaryIndex":0}), json!({"itemId":"r","summaryIndex":1})];
        assert_eq!(notices(&mut client, &mut turn, "item/reasoning/summaryPartAdded", &parts), [json!({"type":"thinking_delta","text":"\n\n"})]);

        let plan = json!({"explanation":null,"plan":[{"step":"Read","status":"completed"},{"step":"Fix","status":"inProgress"},{"step":"Test","status":"pending"}]});
        assert_eq!(notices(&mut client, &mut turn, "turn/plan/updated", &[plan]), [json!({"type":"plan","steps":[
            {"text":"Read","status":"done"},{"text":"Fix","status":"running"},{"text":"Test","status":"pending"}]})]);

        let search = |query: &str| json!({"item":{"type":"webSearch","id":"w","query":query,"action":{"type":"other"}}});
        assert!(notices(&mut client, &mut turn, "item/started", &[search("")]).is_empty(), "it does not say yet what it looks for");
        assert_eq!(notices(&mut client, &mut turn, "item/completed", &[search("tauri menu")])[0]["input"], r#"{"query":"tauri menu"}"#);
    }

    #[test]
    fn codex_sub_agents_begin_and_end_in_the_app_server_too() {
        let (mut client, mut turn) = (Client::new(Agent::Codex), Turn::default());
        let events = notices(&mut client, &mut turn, "item/completed", &[
            json!({"item":{"type":"collabAgentToolCall","id":"s","tool":"spawnAgent","status":"completed","prompt":"Look around","model":null,
                "receiverThreadIds":["child"],"agentsStates":{"child":{"status":"running","message":null}}}}),
            json!({"item":{"type":"collabAgentToolCall","id":"w","tool":"wait","status":"completed","prompt":null,
                "receiverThreadIds":["child"],"agentsStates":{"child":{"status":"completed","message":"Nothing there."}}}}),
        ]);
        let kinds: Vec<_> = events.iter().map(|event| event["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["tool_call", "tool_result", "subagent_start", "tool_call", "tool_result", "subagent_end"]);
        assert_eq!((&events[0]["name"], &events[0]["input"]), (&json!("spawn_agent"), &json!(r#"{"prompt":"Look around"}"#)));
        assert_eq!((&events[4]["output"], &events[5]["parentToolId"]), (&json!("Nothing there."), &json!("s")));
    }

    #[test]
    fn an_acp_step_can_begin_with_the_question_that_shows_its_change() {
        let mut client = Client::new(Agent::Gemini);
        let mut out = Vec::new();
        let asked = json!({"sessionId":"s","options":[{"optionId":"once","kind":"allow_once"}],"toolCall":{"toolCallId":"1","status":"pending","title":"a.ts: a => b",
            "kind":"edit","locations":[{"path":"/app/a.ts"}],"content":[{"type":"diff","path":"/app/a.ts","oldText":"a\n","newText":"b\n"}]}});
        assert!(client.approval(RequestId::Number(1), "session/request_permission", &asked, Permission::Ask, &mut out).is_none());
        client.update(&json!({"sessionUpdate":"tool_call_update","toolCallId":"1","status":"completed","content":[]}), &mut out);
        // Another agent gives every step a title, what its tool was asked for and what it answered.
        client.update(&json!({"sessionUpdate":"tool_call","toolCallId":"2","status":"pending","title":"bash","kind":"execute","rawInput":{}}), &mut out);
        client.update(&json!({"sessionUpdate":"tool_call_update","toolCallId":"2","status":"completed","title":"Tests","rawInput":{"command":"pnpm test"},
            "content":[{"type":"content","content":{"type":"text","text":"ok"}}],"rawOutput":{"output":"raw"}}), &mut out);
        client.update(&json!({"sessionUpdate":"plan","entries":[{"content":"Fix","priority":"high","status":"in_progress"}]}), &mut out);
        let events = json_of(&out);
        let kinds: Vec<_> = events.iter().map(|event| event["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["tool_call", "permission_request", "tool_result", "tool_call", "tool_result", "plan"]);
        assert_eq!((&events[0]["name"], &events[0]["input"]), (&json!("Edit"), &json!(r#"{"path":"/app/a.ts","title":"a.ts: a => b"}"#)));
        assert_eq!(events[0]["changes"][0]["hunks"], json!([{"old":1,"new":1,"lines":["-a","+b"]}]));
        assert_eq!((&events[2]["changes"][0]["added"], &events[2]["filePaths"]), (&json!(1), &json!(["/app/a.ts"])));
        assert_eq!((&events[3]["name"], &events[4]["output"], &events[5]["steps"][0]["status"]), (&json!("Bash"), &json!("ok"), &json!("running")));
    }

    /// What Vibe 3.2 sends: the step first, then a question with its number alone.
    #[test]
    fn a_question_with_a_number_alone_is_about_the_step_told_under_it_and_no_other() {
        let mut client = Client::new(Agent::Opencode);
        let tell = |client: &mut Client, id: &str, title: &str, tool: &str, status: &str| client.update(&json!({"sessionUpdate":"tool_call","toolCallId":id,"title":title,
            "kind":"other","status":status,"rawInput":{"id":7},"_meta":{"tool_name":tool,"effect_kind":"tool"}}), &mut Vec::new());
        let asked = |client: &mut Client, wire: i64, call: Value| {
            let mut out = Vec::new();
            let request = json!({"sessionId":"s","options":[{"optionId":"once","kind":"allow_once"}],"toolCall":call});
            assert!(client.approval(RequestId::Number(wire), "session/request_permission", &request, Permission::Ask, &mut out).is_none());
            let Some(ChatEvent::PermissionRequest { tool, summary, .. }) = out.pop() else { panic!() };
            (tool, summary)
        };
        tell(&mut client, "1", "Looking at notes", "mcp_notes.show.all", "pending");
        tell(&mut client, "2", "Deleting", "mcp_company-crm.delete", "pending");
        assert_eq!(asked(&mut client, 1, json!({"toolCallId":"1"})), ("mcp__notes__show.all".into(), r#"{"id":7}"#.into()));
        assert_eq!(asked(&mut client, 2, json!({"toolCallId":"2"})).0, "mcp__company-crm__delete");
        // A step of Vibe itself keeps its title, and the card gets all that was told about it.
        tell(&mut client, "3", "Plan the work", "todo", "pending");
        let (tool, summary) = asked(&mut client, 3, json!({"toolCallId":"3"}));
        assert_eq!((tool.as_str(), &serde_json::from_str::<Value>(&summary).unwrap()["toolCall"]["rawInput"]), ("Plan the work", &json!({"id":7})));
        // A number nobody told about, one of a step that has ended, and a request that names itself.
        tell(&mut client, "4", "Looking at notes", "mcp_notes.show", "completed");
        for call in [json!({"toolCallId":"9"}), json!({"toolCallId":"4"})] {
            let (tool, _) = asked(&mut client, 4, call);
            assert!(!tool.contains("notes") && tool != "tool", "{tool}");
            client.pending.clear();
        }
        assert_eq!(asked(&mut client, 5, json!({"toolCallId":"1","title":"Something else"})).0, "Something else");
    }

    #[test]
    fn a_form_of_a_server_is_not_taken_for_an_approval() {
        let mut client = Client::new(Agent::Codex);
        let form = json!({"threadId": "t", "serverName": "files", "mode": "form", "message": "Your name?", "requestedSchema": {}, "_meta": null});
        let (reply, events) = ask(&mut client, 1, &form, Permission::Yolo);
        assert!(events.is_empty());
        assert_eq!(reply.unwrap()["error"]["code"], -32601);
    }

    #[test]
    fn acp_sets_model_then_thought_level_then_policy_before_prompt() {
        let mut client = Client::new(Agent::Gemini);
        let mut turn = Turn::default();
        let mut out = Vec::new();
        let cfg = Config {
            computer: None,
            agent: Agent::Gemini,
            program: std::path::PathBuf::from("agy"),
            cwd: std::path::PathBuf::from("/tmp"),
            model: Some("gemini-4-carbon".into()),
            effort: Some("medium".into()),
            permission: Permission::Yolo,
            env: vec![],
            disabled_mcp: vec![],
            mcp: Default::default(),
            acp: None,
        };
        let init_req: Value = serde_json::from_str(&client.begin(&cfg, None, "hello".into(), &[]).unwrap()).unwrap();
        assert_eq!(init_req["method"], "initialize");

        let open_req: Value = serde_json::from_str(
            &client
                .receive(&json!({"id": init_req["id"], "result": {"protocolVersion": 1}}).to_string(), &cfg, &[], &mut turn, &mut out)
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(open_req["method"], "session/new");

        let open_res = json!({
            "id": open_req["id"],
            "result": {
                "sessionId": "s1",
                "configOptions": [
                    {"id": "model", "type": "select", "currentValue": "gemini-4-neon", "options": [{"value": "gemini-4-neon", "name": "Gemini Neon"}, {"value": "gemini-4-carbon", "name": "Gemini Carbon"}]},
                    {"id": "thought_level", "category": "thought_level", "type": "select", "currentValue": "high", "options": [{"value": "low"}, {"value": "medium"}, {"value": "high"}, {"value": "xhigh"}]},
                    {"id": "mode", "type": "select", "currentValue": "default", "options": [{"value": "default"}, {"value": "auto"}]}
                ]
            }
        });
        let model_req: Value = serde_json::from_str(
            &client.receive(&open_res.to_string(), &cfg, &[], &mut turn, &mut out).unwrap().unwrap(),
        )
        .unwrap();
        assert_eq!(model_req["method"], "session/set_config_option");
        assert_eq!((&model_req["params"]["configId"], &model_req["params"]["value"]), (&json!("model"), &json!("gemini-4-carbon")));

        let model_res = json!({
            "id": model_req["id"],
            "result": {
                "configOptions": [
                    {"id": "model", "type": "select", "currentValue": "gemini-4-carbon", "options": [{"value": "gemini-4-neon"}, {"value": "gemini-4-carbon"}]},
                    {"id": "thought_level", "category": "thought_level", "type": "select", "currentValue": "high", "options": [{"value": "low"}, {"value": "medium"}, {"value": "high"}]},
                    {"id": "mode", "type": "select", "currentValue": "default", "options": [{"value": "default"}, {"value": "auto"}]}
                ]
            }
        });
        let effort_req: Value = serde_json::from_str(
            &client.receive(&model_res.to_string(), &cfg, &[], &mut turn, &mut out).unwrap().unwrap(),
        )
        .unwrap();
        assert_eq!(effort_req["method"], "session/set_config_option");
        assert_eq!((&effort_req["params"]["configId"], &effort_req["params"]["value"]), (&json!("thought_level"), &json!("medium")));

        let effort_res = json!({
            "id": effort_req["id"],
            "result": {
                "configOptions": [
                    {"id": "thought_level", "category": "thought_level", "type": "select", "currentValue": "medium", "options": [{"value": "low"}, {"value": "medium"}, {"value": "high"}]}
                ]
            }
        });
        let policy_req: Value = serde_json::from_str(
            &client.receive(&effort_res.to_string(), &cfg, &[], &mut turn, &mut out).unwrap().unwrap(),
        )
        .unwrap();
        assert_eq!(policy_req["method"], "session/set_config_option");
        assert_eq!((&policy_req["params"]["configId"], &policy_req["params"]["value"]), (&json!("mode"), &json!("auto")));

        let policy_res = json!({
            "id": policy_req["id"],
            "result": {
                "configOptions": [
                    {"id": "mode", "type": "select", "currentValue": "auto", "options": [{"value": "default"}, {"value": "auto"}]}
                ]
            }
        });
        let prompt_req: Value = serde_json::from_str(
            &client.receive(&policy_res.to_string(), &cfg, &[], &mut turn, &mut out).unwrap().unwrap(),
        )
        .unwrap();
        assert_eq!(prompt_req["method"], "session/prompt");
    }

    #[test]
    fn acp_yolo_auto_approves_even_when_only_allow_always_is_offered() {
        let mut client = Client::new(Agent::Gemini);
        let mut out = Vec::new();
        let asked = json!({
            "sessionId": "s",
            "options": [
                {"optionId": "always", "kind": "allow_always"},
                {"optionId": "no", "kind": "reject_once"}
            ],
            "toolCall": {"toolCallId": "1", "status": "pending", "title": "run_command", "kind": "execute"}
        });
        let raw = client
            .approval(RequestId::Number(7), "session/request_permission", &asked, Permission::Yolo, &mut out)
            .expect("YOLO must auto-approve without prompting");
        let reply: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(reply["result"]["outcome"], json!({"outcome": "selected", "optionId": "always"}));
        assert!(!out.iter().any(|e| matches!(e, ChatEvent::PermissionRequest { .. })));
    }

    #[cfg(unix)]
    mod brake {
        use super::*;
        use crate::brake::Kind;

        /// A chat with full rights whose steps the safety brake looks at.
        fn client(dir: &Path) -> Client {
            let mut client = Client::new(Agent::Opencode);
            client.guarded = Some(dir.to_path_buf());
            client
        }

        fn step(client: &mut Client, id: i64, call: Value) -> (Option<Value>, Vec<ChatEvent>) {
            let mut out = Vec::new();
            let asked = json!({"sessionId":"s","options":[{"optionId":"yes","kind":"allow_once"},{"optionId":"ever","kind":"allow_always"},{"optionId":"no","kind":"reject_once"}],"toolCall":call});
            let reply = client.approval(RequestId::Number(id), "session/request_permission", &asked, Permission::Yolo, &mut out);
            out.retain(|event| matches!(event, ChatEvent::PermissionRequest { .. }));
            (reply.map(|line| chosen(&line)), out)
        }

        fn chosen(line: &str) -> Value {
            serde_json::from_str::<Value>(line).unwrap()["result"]["outcome"]["optionId"].clone()
        }

        fn run(id: &str, kind: &str, command: &str) -> Value {
            json!({"toolCallId":id,"status":"pending","title":"bash","kind":kind,"rawInput":{"command":command}})
        }

        fn card(events: &[ChatEvent]) -> (&str, &[Hit]) {
            let [ChatEvent::PermissionRequest { id, brake, always_rule: None, .. }] = events else { panic!("{events:?}") };
            (id, brake)
        }

        const RELEASE: &str = "git push origin v1.0";

        #[test]
        fn full_rights_answer_yes_except_where_the_brake_stops() {
            let dir = tempfile::tempdir().unwrap();
            let mut client = client(dir.path());
            assert_eq!(step(&mut client, 1, run("1", "execute", "pnpm test")).0, Some(json!("yes")));
            let (reply, events) = step(&mut client, 2, run("2", "execute", RELEASE));
            assert!(reply.is_none());
            let (id, hits) = card(&events);
            assert_eq!((hits[0].kind, client.braked(id)), (Kind::Publish, hits));
            assert_eq!(chosen(&client.answer(id, true, true).unwrap()), "yes", "never for ever");
            // The next one asks again, also under the same number.
            assert!(step(&mut client, 3, run("2", "execute", RELEASE)).0.is_none());
        }

        #[test]
        fn two_questions_about_one_command_are_one_card() {
            let dir = tempfile::tempdir().unwrap();
            let mut client = client(dir.path());
            let (_, events) = step(&mut client, 1, run("1", "other", RELEASE));
            client.answer(card(&events).0, true, false).unwrap();
            assert_eq!(step(&mut client, 2, run("1", "execute", RELEASE)).0, Some(json!("yes")));
            assert!(step(&mut client, 3, run("1", "execute", RELEASE)).0.is_none(), "the yes is used up");
            // It was for this command, not for the step.
            let (_, events) = step(&mut client, 4, run("4", "other", RELEASE));
            client.answer(card(&events).0, true, false).unwrap();
            assert!(step(&mut client, 5, run("4", "execute", "git push origin v2.0")).0.is_none());
        }

        #[test]
        fn a_question_without_the_command_is_about_the_one_told_before() {
            let dir = tempfile::tempdir().unwrap();
            let mut client = client(dir.path());
            client.update(&json!({"sessionUpdate":"tool_call","toolCallId":"1","status":"pending","title":"bash","kind":"execute","rawInput":{"command":RELEASE}}), &mut Vec::new());
            assert_eq!(card(&step(&mut client, 1, json!({"toolCallId":"1"})).1).1[0].kind, Kind::Publish);
            assert_eq!(card(&step(&mut client, 2, json!({"toolCallId":"2","kind":"execute","title":"bash"})).1).1[0].kind, Kind::Send, "nobody knows what it runs");
        }

        #[test]
        fn with_nobody_there_it_is_refused_at_once_and_told() {
            let dir = tempfile::tempdir().unwrap();
            let mut client = client(dir.path());
            let mut none = Consents::default();
            let (_, mut events) = step(&mut client, 1, run("1", "execute", RELEASE));
            assert!(client.brake(&mut events, None, &mut none).is_none() && events.len() == 1, "the person answers");
            let (line, undone) = client.brake(&mut events, Some(Mode::Chat), &mut none).unwrap();
            assert_eq!((chosen(&line), undone.len(), events.len()), (json!("no"), 1, 0));
            // What still waits when the quiet begins.
            let (_, events) = step(&mut client, 2, run("2", "execute", RELEASE));
            let refused = client.refuse_braked();
            assert_eq!((refused.len(), refused[0].0.as_str(), chosen(&refused[0].1)), (1, card(&events).0, json!("no")));
            assert!(client.refuse_braked().is_empty());
        }

        fn codex_client(project: &Path, runtime: &Path) -> Client {
            let mut client = Client::new(Agent::Codex);
            client.guarded = Some(project.to_path_buf());
            client.brake_runtime = Some(runtime.to_path_buf());
            client
        }

        fn codex_ask(
            client: &mut Client,
            id: i64,
            method: &str,
            params: &Value,
        ) -> (Option<Value>, Vec<ChatEvent>) {
            let mut out = Vec::new();
            let reply = client.approval(RequestId::Number(id), method, params, Permission::Yolo, &mut out);
            out.retain(|event| matches!(event, ChatEvent::PermissionRequest { .. }));
            (reply.map(|line| serde_json::from_str(&line).unwrap()), out)
        }

        #[test]
        fn codex_yolo_uses_untrusted_policy_when_brake_is_enabled() {
            let dir = tempfile::tempdir().unwrap();
            let cfg = Config {
                computer: None,
                agent: Agent::Codex,
                program: PathBuf::from("codex"),
                cwd: dir.path().to_path_buf(),
                model: None,
                effort: None,
                permission: Permission::Yolo,
                env: vec![],
                disabled_mcp: vec![],
                mcp: Default::default(),
                acp: None,
            };
            let mut client = Client::new(Agent::Codex);
            let mut turn = Turn::default();
            let mut out = Vec::new();
            let init_req: Value = serde_json::from_str(&client.begin(&cfg, None, "hi".into(), &[]).unwrap()).unwrap();
            assert!(client.guarded.is_some(), "Codex must enable the safety brake");
            let open_lines = client
                .receive(&json!({"id": init_req["id"], "result": {"userAgent": "test"}}).to_string(), &cfg, &[], &mut turn, &mut out)
                .unwrap()
                .unwrap();
            let start_req: Value = serde_json::from_str(open_lines.lines().nth(1).unwrap()).unwrap();
            assert_eq!(start_req["method"], "thread/start");
            assert_eq!(start_req["params"]["approvalPolicy"], "untrusted");
            assert_eq!(start_req["params"]["sandbox"], "danger-full-access");
            assert_eq!(start_req["params"]["approvalsReviewer"], "user");

            // Without the brake (guarded = None), YOLO keeps the legacy "never" policy.
            let mut unguarded = Client::new(Agent::Codex);
            let unguarded_lines = unguarded.open(&cfg, None, &json!({})).unwrap();
            let unguarded_req: Value = serde_json::from_str(unguarded_lines.lines().nth(1).unwrap()).unwrap();
            assert_eq!(unguarded_req["params"]["approvalPolicy"], "never");
            assert_eq!(unguarded_req["params"]["sandbox"], "danger-full-access");
        }

        #[test]
        fn codex_yolo_auto_approves_safe_commands_and_stops_risky_ones_with_brake() {
            let tmp = tempfile::tempdir().unwrap();
            let project = tmp.path().join("project");
            let runtime = tmp.path().join("runtime");
            std::fs::create_dir_all(&project).unwrap();
            std::fs::create_dir_all(runtime.join("brake")).unwrap();
            let mut client = codex_client(&project, &runtime);

            // Safe command passes immediately with no card.
            let (reply, events) = codex_ask(
                &mut client,
                1,
                "item/commandExecution/requestApproval",
                &json!({"threadId": "t", "turnId": "u", "itemId": "c1", "command": "git status"}),
            );
            assert!(events.is_empty());
            assert_eq!(reply.unwrap()["result"], json!({"decision": "accept"}));

            // Deleting outside the project stops on a brake card without Always.
            let (reply, events) = codex_ask(
                &mut client,
                2,
                "item/commandExecution/requestApproval",
                &json!({"threadId": "t", "turnId": "u", "itemId": "c2", "command": "rm -rf ~/Documents"}),
            );
            assert!(reply.is_none());
            let (id, hits) = card(&events);
            assert_eq!(hits[0].kind, Kind::Delete);
            assert_eq!(client.braked(id), hits);
            let accepted: Value = serde_json::from_str(&client.answer(id, true, true).unwrap()).unwrap();
            assert_eq!(accepted, json!({"id": 2, "result": {"decision": "accept"}}));

            // Force push to main also stops; declining sends "decline".
            let (reply, events) = codex_ask(
                &mut client,
                3,
                "item/commandExecution/requestApproval",
                &json!({"threadId": "t", "turnId": "u", "itemId": "c3", "command": "git push --force origin main"}),
            );
            assert!(reply.is_none());
            let (id, hits) = card(&events);
            assert_eq!(hits[0].kind, Kind::Delete);
            let declined: Value = serde_json::from_str(&client.answer(id, false, false).unwrap()).unwrap();
            assert_eq!(declined, json!({"id": 3, "result": {"decision": "decline"}}));

            // Legacy execCommandApproval is braked too and responds with legacy decisions.
            let (reply, events) = codex_ask(
                &mut client,
                4,
                "execCommandApproval",
                &json!({"conversationId": "t", "callId": "k1", "command": ["git", "push", "--force", "origin", "main"], "cwd": project, "parsedCmd": []}),
            );
            assert!(reply.is_none());
            let (id, hits) = card(&events);
            assert_eq!(hits[0].kind, Kind::Delete);
            let approved: Value = serde_json::from_str(&client.answer(id, true, false).unwrap()).unwrap();
            assert_eq!(approved, json!({"id": 4, "result": {"decision": "approved"}}));
        }

        #[test]
        fn codex_yolo_enforces_project_rules_and_guarded_files_on_file_changes() {
            let tmp = tempfile::tempdir().unwrap();
            let support = tmp.path().join("support");
            let runtime = tmp.path().join("runtime");
            let project = tmp.path().join("project");
            std::fs::create_dir_all(&support).unwrap();
            std::fs::create_dir_all(runtime.join("brake")).unwrap();
            std::fs::create_dir_all(project.join(".git")).unwrap();
            let project = std::fs::canonicalize(&project).unwrap();
            let key = crate::project_rules::project_key(&project).unwrap();
            let store = crate::project_rules::Store::new(&support, &runtime);
            store
                .save(
                    &key,
                    crate::project_rules::RuleDraft {
                        id: None,
                        name: "Migracji nikt nie rusza".into(),
                        kind: crate::project_rules::RuleKind::File,
                        patterns: vec!["migrations/**".into()],
                        exceptions: vec!["!migrations/README.md".into()],
                    },
                )
                .unwrap();

            let mut client = codex_client(&project, &runtime);
            let mut turn = Turn::default();

            // Unprotected file change auto-approves in YOLO.
            client.notification(
                "item/started",
                &json!({"item": {"type": "fileChange", "id": "fc-ok", "changes": [{"path": "src/main.rs", "kind": {"type": "update"}}]}}),
                &mut turn,
                &mut Vec::new(),
            );
            let (reply, events) = codex_ask(
                &mut client,
                10,
                "item/fileChange/requestApproval",
                &json!({"threadId": "t", "turnId": "u", "itemId": "fc-ok"}),
            );
            assert!(events.is_empty());
            assert_eq!(reply.unwrap()["result"], json!({"decision": "accept"}));

            // Protected migration file stops with a ProjectRule brake card.
            client.notification(
                "item/started",
                &json!({"item": {"type": "fileChange", "id": "fc-mig", "changes": [{"path": "migrations/001.sql", "kind": {"type": "update"}}]}}),
                &mut turn,
                &mut Vec::new(),
            );
            let (reply, events) = codex_ask(
                &mut client,
                11,
                "item/fileChange/requestApproval",
                &json!({"threadId": "t", "turnId": "u", "itemId": "fc-mig"}),
            );
            assert!(reply.is_none());
            let (id, hits) = card(&events);
            assert_eq!(hits[0].kind, Kind::ProjectRule);
            assert_eq!(hits[0].target, "migrations/001.sql");
            let declined: Value = serde_json::from_str(&client.answer(id, false, false).unwrap()).unwrap();
            assert_eq!(declined, json!({"id": 11, "result": {"decision": "decline"}}));

            // Guarded brake file is refused immediately with no PermissionRequest card.
            let guarded_path = runtime.join("brake/on").display().to_string();
            client.notification(
                "item/started",
                &json!({"item": {"type": "fileChange", "id": "fc-guard", "changes": [{"path": guarded_path, "kind": {"type": "update"}}]}}),
                &mut turn,
                &mut Vec::new(),
            );
            let (reply, events) = codex_ask(
                &mut client,
                12,
                "item/fileChange/requestApproval",
                &json!({"threadId": "t", "turnId": "u", "itemId": "fc-guard"}),
            );
            assert!(events.is_empty(), "guarded brake files must never show an approval card");
            assert_eq!(reply.unwrap()["result"], json!({"decision": "decline"}));

            // Legacy applyPatchApproval touching a guarded file is also refused at once.
            let guarded_rule = runtime.join("brake/rules/r.json").display().to_string();
            let mut file_changes = serde_json::Map::new();
            file_changes.insert(guarded_rule, json!({"type": "update", "unified_diff": ""}));
            let (reply, events) = codex_ask(
                &mut client,
                13,
                "applyPatchApproval",
                &json!({"conversationId": "t", "callId": "p1", "fileChanges": file_changes}),
            );
            assert!(events.is_empty());
            assert!(reply.unwrap()["result"]["decision"]["denied"].is_object());
        }

        #[test]
        fn codex_yolo_brakes_risky_mcp_tools_and_refuses_when_nobody_can_answer() {
            let tmp = tempfile::tempdir().unwrap();
            let project = tmp.path().join("project");
            let runtime = tmp.path().join("runtime");
            std::fs::create_dir_all(&project).unwrap();
            std::fs::create_dir_all(runtime.join("brake")).unwrap();
            let mut client = codex_client(&project, &runtime);

            // Read-only MCP tool auto-approves in YOLO.
            let safe = question("crm", "list_tasks", json!({}));
            let (reply, events) = codex_ask(&mut client, 20, "mcpServer/elicitation/request", &safe);
            assert!(events.is_empty());
            assert_eq!(reply.unwrap()["result"], json!({"action": "accept", "content": {}}));

            // Destructive MCP tool stops on a brake card without Always or session persist.
            let risky = question("crm", "delete_task", json!({"id": 42}));
            let (reply, events) = codex_ask(&mut client, 21, "mcpServer/elicitation/request", &risky);
            assert!(reply.is_none());
            let (id, hits) = card(&events);
            assert_eq!(hits[0].kind, Kind::Delete);
            assert_eq!(client.braked(id), hits);
            let accepted: Value = serde_json::from_str(&client.answer(id, true, true).unwrap()).unwrap();
            assert_eq!(accepted, json!({"id": 21, "result": {"action": "accept", "content": {}}}));

            // When nobody can answer (quiet evening / headless), `client.brake` declines at once.
            let mut none = Consents::default();
            let (_, mut events) = codex_ask(&mut client, 22, "mcpServer/elicitation/request", &risky);
            assert!(client.brake(&mut events, None, &mut none).is_none() && events.len() == 1);
            let (line, undone) = client.brake(&mut events, Some(Mode::Chat), &mut none).unwrap();
            let reply: Value = serde_json::from_str(&line).unwrap();
            assert_eq!((reply["result"]["action"].as_str(), undone.len(), events.len()), (Some("decline"), 1, 0));

            // Waiting braked Codex requests are also declined by `refuse_braked`.
            let (_, events) = codex_ask(
                &mut client,
                23,
                "item/commandExecution/requestApproval",
                &json!({"threadId": "t", "turnId": "u", "itemId": "c23", "command": RELEASE}),
            );
            let id = card(&events).0.to_string();
            let refused = client.refuse_braked();
            assert_eq!(refused.len(), 1);
            assert_eq!(refused[0].0, id);
            assert_eq!(serde_json::from_str::<Value>(&refused[0].1).unwrap()["result"], json!({"decision": "decline"}));
            assert!(client.refuse_braked().is_empty());
        }
    }
}
