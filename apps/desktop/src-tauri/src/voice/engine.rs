//! Live conversation engines: Local, OpenAI Realtime, Gemini Live, Claude cascade.
//! Selection, Auto fallback and tool-call round trips are decided here so tests
//! can drive them with fakes and never open a network socket.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
#[cfg(test)]
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// User-facing choice on the Głos screen. Auto is the default.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EngineChoice {
    #[default]
    Auto,
    Local,
    Openai,
    Gemini,
    Claude,
}

/// Concrete engine that actually runs a turn.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EngineId {
    Local,
    Openai,
    Gemini,
    Claude,
}

impl EngineId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Openai => "openai",
            Self::Gemini => "gemini",
            Self::Claude => "claude",
        }
    }
}

/// What the machine can use right now. Keys come from the OS keychain, never files.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Availability {
    pub local_ready: bool,
    pub openai_key: bool,
    pub gemini_key: bool,
    pub claude_key: bool,
    pub online: bool,
    pub computer_control: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FailReason {
    Offline,
    Limit,
    Auth,
    Provider,
}

impl EngineChoice {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "auto" => Some(Self::Auto),
            "local" => Some(Self::Local),
            "openai" => Some(Self::Openai),
            "gemini" => Some(Self::Gemini),
            "claude" => Some(Self::Claude),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Local => "local",
            Self::Openai => "openai",
            Self::Gemini => "gemini",
            Self::Claude => "claude",
        }
    }
}

fn paid_ready(id: EngineId, avail: &Availability) -> bool {
    avail.online
        && match id {
            EngineId::Local => true,
            EngineId::Openai => avail.openai_key,
            EngineId::Gemini => avail.gemini_key,
            EngineId::Claude => avail.claude_key,
        }
}

/// Pick the engine for a new conversation.
/// Auto uses whatever paid key is present (OpenAI, then Gemini, then Claude)
/// and stays on Local when the machine is offline or has no key.
pub fn pick_engine(choice: EngineChoice, avail: &Availability) -> EngineId {
    match choice {
        EngineChoice::Local => EngineId::Local,
        EngineChoice::Openai if paid_ready(EngineId::Openai, avail) => EngineId::Openai,
        EngineChoice::Gemini if paid_ready(EngineId::Gemini, avail) => EngineId::Gemini,
        EngineChoice::Claude if paid_ready(EngineId::Claude, avail) => EngineId::Claude,
        EngineChoice::Auto if !avail.online => EngineId::Local,
        EngineChoice::Auto if avail.openai_key => EngineId::Openai,
        EngineChoice::Auto if avail.gemini_key => EngineId::Gemini,
        EngineChoice::Auto if avail.claude_key => EngineId::Claude,
        _ => EngineId::Local,
    }
}

/// After a paid engine fails mid-conversation, continue on Local.
pub fn fallback_after_failure(current: EngineId, reason: FailReason, avail: &Availability) -> EngineId {
    let _ = avail;
    match reason {
        FailReason::Offline | FailReason::Limit | FailReason::Auth | FailReason::Provider
            if current != EngineId::Local =>
        {
            EngineId::Local
        }
        _ => current,
    }
}

/// Running cost of paid APIs, in USD.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CostCounter {
    pub usd: f64,
    pub engine: Option<EngineId>,
}

fn per_million(tokens: u64, usd_per_million: f64) -> f64 {
    (tokens as f64) * usd_per_million / 1_000_000.0
}

impl CostCounter {
    pub fn add_openai_realtime(&mut self, audio_in: u64, audio_out: u64, text_in: u64, text_out: u64) {
        // gpt-realtime-2.1 published rates, checked 2026-12-20.
        self.usd += per_million(audio_in, 32.0)
            + per_million(audio_out, 64.0)
            + per_million(text_in, 4.0)
            + per_million(text_out, 24.0);
        self.engine = Some(EngineId::Openai);
    }

    pub fn add_gemini_live(&mut self, audio_in: u64, audio_out: u64, text_in: u64, text_out: u64) {
        // gemini-live-1 published rates, checked 2026-12-20.
        self.usd += per_million(audio_in, 3.0)
            + per_million(audio_out, 12.0)
            + per_million(text_in, 0.75)
            + per_million(text_out, 4.50);
        self.engine = Some(EngineId::Gemini);
    }

    pub fn add_claude_cascade(&mut self, text_in: u64, text_out: u64) {
        // claude-sonnet-5-5 published rates, checked 2026-12-20.
        self.usd += per_million(text_in, 2.0) + per_million(text_out, 10.0);
        self.engine = Some(EngineId::Claude);
    }
}

/// One tool the live engine may call.
#[derive(Clone, Debug, PartialEq)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

/// Executes Desk MCP tools and, when present, computer-control tools.
pub trait VoiceTools: Send + Sync {
    fn list(&self) -> Vec<ToolSpec>;
    fn call(&self, name: &str, args: &Value) -> Result<Value, String>;
}

/// Fake tools used by tests: records every call and returns a canned payload.
#[cfg(test)]
#[derive(Default)]
pub struct FakeTools {
    pub calls: Mutex<Vec<(String, Value)>>,
    pub computer: bool,
}

#[cfg(test)]
impl VoiceTools for FakeTools {
    fn list(&self) -> Vec<ToolSpec> {
        let mut tools = vec![ToolSpec {
            name: "list_projects".into(),
            description: "List projects".into(),
            parameters: json!({"type": "object", "properties": {}}),
        }];
        if self.computer {
            tools.push(ToolSpec {
                name: "computer_control".into(),
                description: "Control an approved app".into(),
                parameters: json!({"type": "object"}),
            });
        }
        tools
    }

    fn call(&self, name: &str, args: &Value) -> Result<Value, String> {
        self.calls.lock().unwrap().push((name.to_string(), args.clone()));
        Ok(json!({ "ok": true, "tool": name }))
    }
}

/// Provider-shaped tool call extracted from a live event.
#[derive(Clone, Debug, PartialEq)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

fn parse_args(raw: &Value) -> Value {
    match raw {
        Value::String(s) => serde_json::from_str(s).unwrap_or_else(|_| json!({})),
        Value::Null => json!({}),
        other => other.clone(),
    }
}

/// Run one tool call and return the payload to send back to the provider.
pub fn round_trip(tools: &dyn VoiceTools, call: &ToolCall) -> Result<Value, String> {
    tools.call(&call.name, &call.arguments)
}

/// OpenAI Realtime: parse a `response.function_call_arguments.done` (or output_item) event.
pub fn parse_openai_tool_call(event: &Value) -> Option<ToolCall> {
    let kind = event.get("type").and_then(Value::as_str).unwrap_or("");
    if kind == "response.function_call_arguments.done" {
        let id = event.get("call_id").and_then(Value::as_str)?.to_string();
        let name = event.get("name").and_then(Value::as_str)?.to_string();
        let arguments = parse_args(event.get("arguments").unwrap_or(&Value::Null));
        return Some(ToolCall { id, name, arguments });
    }
    let item = event.get("item").unwrap_or(event);
    if item.get("type").and_then(Value::as_str) == Some("function_call") {
        let id = item
            .get("call_id")
            .or_else(|| item.get("id"))
            .and_then(Value::as_str)?
            .to_string();
        let name = item.get("name").and_then(Value::as_str)?.to_string();
        let arguments = parse_args(item.get("arguments").unwrap_or(&Value::Null));
        return Some(ToolCall { id, name, arguments });
    }
    None
}

/// OpenAI Realtime: client event that returns the tool result.
pub fn openai_tool_result_event(call_id: &str, output: &Value) -> Value {
    json!({
        "type": "conversation.item.create",
        "item": {
            "type": "function_call_output",
            "call_id": call_id,
            "output": output.to_string(),
        }
    })
}

/// Gemini Live: parse a `toolCall` server message.
pub fn parse_gemini_tool_calls(event: &Value) -> Vec<ToolCall> {
    event
        .pointer("/toolCall/functionCalls")
        .and_then(Value::as_array)
        .map(|calls| {
            calls
                .iter()
                .filter_map(|call| {
                    Some(ToolCall {
                        id: call.get("id").and_then(Value::as_str)?.to_string(),
                        name: call.get("name").and_then(Value::as_str)?.to_string(),
                        arguments: call.get("args").cloned().unwrap_or_else(|| json!({})),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Gemini Live: client `toolResponse` message.
pub fn gemini_tool_response(calls: &[(ToolCall, Value)]) -> Value {
    json!({
        "toolResponse": {
            "functionResponses": calls.iter().map(|(call, output)| json!({
                "id": call.id,
                "name": call.name,
                "response": output,
            })).collect::<Vec<_>>()
        }
    })
}

/// Claude Messages: parse `tool_use` blocks from a response.
pub fn parse_claude_tool_uses(response: &Value) -> Vec<ToolCall> {
    response
        .get("content")
        .and_then(Value::as_array)
        .map(|blocks| {
            blocks
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_use"))
                .filter_map(|b| {
                    Some(ToolCall {
                        id: b.get("id").and_then(Value::as_str)?.to_string(),
                        name: b.get("name").and_then(Value::as_str)?.to_string(),
                        arguments: b.get("input").cloned().unwrap_or_else(|| json!({})),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Claude Messages: `tool_result` content block.
pub fn claude_tool_result(call_id: &str, output: &Value) -> Value {
    json!({
        "type": "tool_result",
        "tool_use_id": call_id,
        "content": output.to_string(),
    })
}

fn openai_tools(tools: &[ToolSpec]) -> Vec<Value> {
    tools
        .iter()
        .map(|t| {
            json!({
                "type": "function",
                "name": t.name,
                "description": t.description,
                "parameters": t.parameters,
            })
        })
        .collect()
}

/// OpenAI Realtime session.update that registers tools and PCM 24 kHz audio.
pub fn openai_session_update(tools: &[ToolSpec]) -> Value {
    json!({
        "type": "session.update",
        "session": {
            "type": "realtime",
            "model": "gpt-realtime-2.1",
            "tools": openai_tools(tools),
            "tool_choice": "auto",
            "audio": {
                "input": { "format": { "type": "audio/pcm", "rate": 24000 } },
                "output": { "format": { "type": "audio/pcm", "rate": 24000 } }
            }
        }
    })
}

/// Gemini Live setup message with tools and 16 kHz PCM.
pub fn gemini_setup(tools: &[ToolSpec]) -> Value {
    json!({
        "setup": {
            "model": "models/gemini-live-1",
            "generationConfig": { "responseModalities": ["AUDIO"] },
            "inputAudioTranscription": {},
            "outputAudioTranscription": {},
            "tools": [{
                "functionDeclarations": tools.iter().map(|t| json!({
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.parameters,
                })).collect::<Vec<_>>()
            }]
        }
    })
}

/// In-memory conversation that can switch engines without dropping history.
pub struct LiveConversation {
    pub history: Vec<String>,
    pub engine: EngineId,
    pub dropped: bool,
}

impl LiveConversation {
    pub fn start(engine: EngineId) -> Self {
        Self {
            history: Vec::new(),
            engine,
            dropped: false,
        }
    }

    pub fn say(&mut self, text: &str) {
        self.history.push(text.to_string());
    }

    pub fn fail_over(&mut self, reason: FailReason, avail: &Availability) {
        self.engine = fallback_after_failure(self.engine, reason, avail);
        self.dropped = false;
    }
}

/// OS keychain facade. Tests use MemoryKeychain; production uses the OS store.
pub trait Keychain: Send + Sync {
    fn get(&self, account: &str) -> Option<String>;
    fn set(&self, account: &str, secret: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

#[cfg(test)]
#[derive(Default)]
pub struct MemoryKeychain {
    inner: Mutex<HashMap<String, String>>,
}

#[cfg(test)]
impl Keychain for MemoryKeychain {
    fn get(&self, account: &str) -> Option<String> {
        self.inner.lock().unwrap().get(account).cloned()
    }
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        self.inner
            .lock()
            .unwrap()
            .insert(account.to_string(), secret.to_string());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        self.inner.lock().unwrap().remove(account);
        Ok(())
    }
}

pub fn availability_from_keys(keys: &dyn Keychain, online: bool, local_ready: bool, computer: bool) -> Availability {
    Availability {
        local_ready,
        openai_key: keys.get("openai").is_some(),
        gemini_key: keys.get("gemini").is_some(),
        claude_key: keys.get("claude").is_some(),
        online,
        computer_control: computer,
    }
}

/// Status returned to the Głos screen. Never includes secret values.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub choice: EngineChoice,
    pub active: EngineId,
    pub openai_key: bool,
    pub gemini_key: bool,
    pub claude_key: bool,
    pub cost_usd: f64,
    pub computer_control: bool,
}

pub fn status(choice: EngineChoice, keys: &dyn Keychain, cost: &CostCounter, computer: bool, online: bool, local_ready: bool) -> EngineStatus {
    let avail = availability_from_keys(keys, online, local_ready, computer);
    EngineStatus {
        choice,
        active: pick_engine(choice, &avail),
        openai_key: avail.openai_key,
        gemini_key: avail.gemini_key,
        claude_key: avail.claude_key,
        cost_usd: cost.usd,
        computer_control: computer,
    }
}

/// Shared live-session state managed by Tauri.
pub struct EngineHub {
    pub choice: Mutex<EngineChoice>,
    pub cost: Mutex<CostCounter>,
    pub keys: Arc<dyn Keychain>,
    pub support: std::path::PathBuf,
}

impl EngineHub {
    pub fn new(keys: Arc<dyn Keychain>, support: std::path::PathBuf) -> Self {
        let choice = load_choice(&support);
        Self {
            choice: Mutex::new(choice),
            cost: Mutex::new(CostCounter::default()),
            keys,
            support,
        }
    }
}

fn choice_path(support: &std::path::Path) -> std::path::PathBuf {
    support.join("voice-engine.json")
}

pub fn load_choice(support: &std::path::Path) -> EngineChoice {
    let Ok(raw) = std::fs::read_to_string(choice_path(support)) else {
        return EngineChoice::Auto;
    };
    serde_json::from_str::<Value>(&raw)
        .ok()
        .and_then(|v| v.get("choice").and_then(Value::as_str).and_then(EngineChoice::parse))
        .unwrap_or(EngineChoice::Auto)
}

pub fn save_choice(support: &std::path::Path, choice: EngineChoice) -> Result<(), String> {
    std::fs::create_dir_all(support).map_err(|e| e.to_string())?;
    let body = json!({ "choice": choice.as_str() });
    std::fs::write(choice_path(support), body.to_string()).map_err(|e| e.to_string())
}

/// Best-effort reachability check. A failed connect means Auto stays Local.
pub fn network_online() -> bool {
    use std::net::{SocketAddr, TcpStream};
    use std::time::Duration;
    let addr: SocketAddr = "1.1.1.1:443".parse().expect("static address");
    TcpStream::connect_timeout(&addr, Duration::from_millis(400)).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn avail(openai: bool, gemini: bool, claude: bool, online: bool) -> Availability {
        Availability {
            local_ready: true,
            openai_key: openai,
            gemini_key: gemini,
            claude_key: claude,
            online,
            computer_control: false,
        }
    }

    #[test]
    fn auto_is_the_default_choice() {
        assert_eq!(EngineChoice::default(), EngineChoice::Auto);
    }

    #[test]
    fn auto_picks_openai_when_that_key_is_present() {
        assert_eq!(
            pick_engine(EngineChoice::Auto, &avail(true, true, true, true)),
            EngineId::Openai
        );
    }

    #[test]
    fn auto_picks_gemini_when_openai_key_is_missing() {
        assert_eq!(
            pick_engine(EngineChoice::Auto, &avail(false, true, true, true)),
            EngineId::Gemini
        );
    }

    #[test]
    fn auto_picks_claude_cascade_when_only_claude_key_is_present() {
        assert_eq!(
            pick_engine(EngineChoice::Auto, &avail(false, false, true, true)),
            EngineId::Claude
        );
    }

    #[test]
    fn auto_falls_back_to_local_without_keys_or_network() {
        assert_eq!(
            pick_engine(EngineChoice::Auto, &avail(false, false, false, true)),
            EngineId::Local
        );
        assert_eq!(
            pick_engine(EngineChoice::Auto, &avail(true, true, true, false)),
            EngineId::Local
        );
    }

    #[test]
    fn explicit_local_stays_local_even_when_cloud_keys_exist() {
        assert_eq!(
            pick_engine(EngineChoice::Local, &avail(true, true, true, true)),
            EngineId::Local
        );
    }

    #[test]
    fn paid_engine_falls_back_to_local_on_offline_or_limit_without_dropping() {
        let mut conv = LiveConversation::start(EngineId::Openai);
        conv.say("lista projektów");
        conv.fail_over(FailReason::Offline, &avail(true, false, false, false));
        assert_eq!(conv.engine, EngineId::Local);
        assert!(!conv.dropped, "fallback must keep the conversation");
        assert_eq!(conv.history, vec!["lista projektów".to_string()]);

        let mut conv = LiveConversation::start(EngineId::Gemini);
        conv.say("otwórz sesję");
        conv.fail_over(FailReason::Limit, &avail(false, true, false, true));
        assert_eq!(conv.engine, EngineId::Local);
        assert!(!conv.dropped);
        assert_eq!(conv.history, vec!["otwórz sesję".to_string()]);
    }

    #[test]
    fn tool_round_trip_runs_desk_tool_and_returns_provider_payloads() {
        let tools = FakeTools::default();
        let call = ToolCall {
            id: "call_1".into(),
            name: "list_projects".into(),
            arguments: json!({}),
        };
        let result = round_trip(&tools, &call).expect("round trip");
        assert_eq!(result["tool"], "list_projects");
        assert_eq!(tools.calls.lock().unwrap().len(), 1);

        let openai_event = json!({
            "type": "response.function_call_arguments.done",
            "call_id": "call_1",
            "name": "list_projects",
            "arguments": "{}"
        });
        let parsed = parse_openai_tool_call(&openai_event).expect("openai tool call");
        assert_eq!(parsed.name, "list_projects");
        let out = openai_tool_result_event(&parsed.id, &result);
        assert_eq!(out["type"], "conversation.item.create");
        assert_eq!(out["item"]["type"], "function_call_output");
        assert_eq!(out["item"]["call_id"], "call_1");

        let gemini_event = json!({
            "toolCall": {
                "functionCalls": [{
                    "id": "fc_1",
                    "name": "list_projects",
                    "args": {}
                }]
            }
        });
        let gemini_calls = parse_gemini_tool_calls(&gemini_event);
        assert_eq!(gemini_calls.len(), 1);
        let gemini_out = gemini_tool_response(&[(gemini_calls[0].clone(), result.clone())]);
        assert_eq!(gemini_out["toolResponse"]["functionResponses"][0]["id"], "fc_1");

        let claude_resp = json!({
            "content": [{
                "type": "tool_use",
                "id": "toolu_1",
                "name": "list_projects",
                "input": {}
            }]
        });
        let claude_calls = parse_claude_tool_uses(&claude_resp);
        assert_eq!(claude_calls[0].id, "toolu_1");
        let claude_out = claude_tool_result("toolu_1", &result);
        assert_eq!(claude_out["type"], "tool_result");
        assert_eq!(claude_out["tool_use_id"], "toolu_1");
    }

    #[test]
    fn computer_control_tool_is_listed_when_present() {
        let tools = FakeTools {
            computer: true,
            ..FakeTools::default()
        };
        let names: Vec<_> = tools.list().into_iter().map(|t| t.name).collect();
        assert!(names.contains(&"computer_control".to_string()));
        let listed = FakeTools::default().list();
        assert!(!listed.iter().any(|t| t.name == "computer_control"));
    }

    #[test]
    fn openai_and_gemini_setup_include_desk_tools() {
        let tools = FakeTools::default().list();
        let openai = openai_session_update(&tools);
        assert_eq!(openai["type"], "session.update");
        assert_eq!(openai["session"]["type"], "realtime");
        assert_eq!(openai["session"]["tools"][0]["name"], "list_projects");
        assert_eq!(openai["session"]["audio"]["input"]["format"]["rate"], 24000);

        let gemini = gemini_setup(&tools);
        assert_eq!(gemini["setup"]["model"], "models/gemini-live-1");
        assert_eq!(
            gemini["setup"]["tools"][0]["functionDeclarations"][0]["name"],
            "list_projects"
        );
    }

    #[test]
    fn cost_counter_adds_published_paid_rates() {
        let mut cost = CostCounter::default();
        // gpt-realtime-2.1: audio in $32 / 1M, audio out $64 / 1M, text in $4, text out $24
        cost.add_openai_realtime(1_000_000, 1_000_000, 1_000_000, 1_000_000);
        assert!((cost.usd - (32.0 + 64.0 + 4.0 + 24.0)).abs() < 1e-9);

        cost.usd = 0.0;
        // gemini-live-1: audio in $3, audio out $12, text in $0.75, text out $4.50
        cost.add_gemini_live(1_000_000, 1_000_000, 1_000_000, 1_000_000);
        assert!((cost.usd - (3.0 + 12.0 + 0.75 + 4.50)).abs() < 1e-9);

        cost.usd = 0.0;
        // claude-sonnet-5-5: $2 in / $10 out per MTok
        cost.add_claude_cascade(1_000_000, 1_000_000);
        assert!((cost.usd - 12.0).abs() < 1e-9);
    }

    #[test]
    fn status_never_exposes_secret_values() {
        let keys = MemoryKeychain::default();
        keys.set("openai", "sk-secret-openai").unwrap();
        let cost = CostCounter {
            usd: 0.12,
            engine: Some(EngineId::Openai),
        };
        let st = status(EngineChoice::Auto, &keys, &cost, false, true, true);
        let json = serde_json::to_string(&st).unwrap();
        assert!(!json.contains("sk-secret"));
        assert!(st.openai_key);
        assert_eq!(st.active, EngineId::Openai);
        assert_eq!(st.choice, EngineChoice::Auto);
    }
}
