//! Shared JSON-RPC discovery cache for lazy-started stdio MCP servers.
//!
//! Answers `initialize`, `tools/list`, `server/discover` and `ping` from disk while the
//! real MCP server process is not running. Never stores environment variable values.
use crate::accounts::write_atomic;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{SystemTime, UNIX_EPOCH};

const MOST: usize = 24;
const GREETING_ID: &str = "desk-late-start";
const NO_SUCH_METHOD: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;

#[derive(Deserialize)]
struct Head {
    #[serde(default)]
    id: Option<Value>,
    #[serde(default)]
    method: Option<String>,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Step {
    /// Respond directly to the agent from cache.
    Answer(String),
    /// Drop silently (notification while child is asleep).
    Nothing,
    /// Forward to the child process. `greet`: replay `initialize` first if spawning now.
    Pass { greet: bool },
}

pub(crate) struct Answers {
    path: PathBuf,
    fingerprint: String,
    off: bool,
    known: BTreeMap<String, Value>,
    hello: Option<Value>,
    confirmed: bool,
    open: HashMap<String, Option<String>>,
    greeted: Option<mpsc::Sender<()>>,
    worked: bool,
    tools_count: usize,
    updated_at: u64,
}

impl Answers {
    pub(crate) fn new(path: PathBuf, fingerprint: String, off: bool) -> Self {
        let (known, tools_count, updated_at) = if off {
            (BTreeMap::new(), 0, 0)
        } else {
            read(&path, &fingerprint)
        };
        Self {
            path,
            fingerprint,
            off,
            known,
            hello: None,
            confirmed: false,
            open: HashMap::new(),
            greeted: None,
            worked: false,
            tools_count,
            updated_at,
        }
    }

    pub(crate) fn agent_says(&mut self, line: &str, runs: bool) -> Step {
        let greet = self.hello.is_some();
        let Ok(head) = serde_json::from_str::<Head>(line) else {
            return Step::Pass { greet };
        };
        if self.off {
            return Step::Pass { greet: false };
        }
        let asleep = if runs { Step::Pass { greet } } else { Step::Nothing };
        let Some(method) = head.method else {
            return asleep;
        };
        let Some(id) = head.id else {
            match method.as_str() {
                "notifications/initialized" => self.confirmed = true,
                "notifications/cancelled" => {
                    let note: Value = serde_json::from_str(line).unwrap_or_default();
                    self.open.remove(&note["params"]["requestId"].to_string());
                }
                _ => {}
            }
            return asleep;
        };
        let key = self.key_of(&method, line);
        if !runs {
            let body = match &key {
                _ if method == "ping" => Some(json!({ "result": {} })),
                Some(key) => self.known.get(key).cloned(),
                None => None,
            };
            if let Some(mut body) = body {
                body["jsonrpc"] = json!("2.0");
                body["id"] = id;
                return Step::Answer(body.to_string());
            }
        }
        self.worked |= key.is_none() && method != "ping";
        self.open.insert(id.to_string(), key);
        Step::Pass { greet }
    }

    /// Process a line from the child server. Returns `(forward_to_agent, invalidated_tools)`.
    pub(crate) fn program_says(&mut self, line: &str) -> (bool, bool) {
        let Ok(Head { id: Some(id), method: None }) = serde_json::from_str::<Head>(line) else {
            return (true, false);
        };
        if id == GREETING_ID {
            if let Some(greeted) = self.greeted.take() {
                let _ = greeted.send(());
            }
            return (false, false);
        }
        let tracked = self.open.remove(&id.to_string());
        if let Some(Some(key)) = tracked {
            if let Some(body) = worth_keeping(line) {
                self.keep(key, body);
            }
            return (true, false);
        }
        if unknown_tool_error(line) {
            self.invalidate();
            return (true, true);
        }
        (true, false)
    }

    pub(crate) fn greeting(&mut self) -> (String, mpsc::Receiver<()>, bool) {
        let (tx, rx) = mpsc::channel();
        self.greeted = Some(tx);
        let hello = json!({
            "jsonrpc": "2.0",
            "id": GREETING_ID,
            "method": "initialize",
            "params": self.hello,
        });
        (hello.to_string(), rx, self.confirmed)
    }

    pub(crate) fn may_rest(&self) -> bool {
        !self.off
            && !self.worked
            && self.confirmed
            && self.open.is_empty()
            && self.hello.is_some()
            && self.known.contains_key(&self.key("tools/list", &Value::Null))
    }

    pub(crate) fn invalidate(&mut self) {
        self.known.clear();
        self.tools_count = 0;
        self.updated_at = 0;
        let _ = std::fs::remove_file(&self.path);
    }

    pub(crate) fn tools_count(&self) -> usize {
        self.tools_count
    }

    pub(crate) fn updated_at(&self) -> u64 {
        self.updated_at
    }

    fn key_of(&mut self, method: &str, line: &str) -> Option<String> {
        if !matches!(method, "server/discover" | "initialize" | "tools/list") {
            return None;
        }
        let params = serde_json::from_str::<Value>(line)
            .ok()?
            .get("params")
            .cloned()
            .unwrap_or_default();
        if method == "initialize" {
            self.hello = Some(params.clone());
        }
        Some(self.key(method, &params))
    }

    fn key(&self, method: &str, params: &Value) -> String {
        let hello = if method == "tools/list" {
            self.hello.as_ref().map(essence)
        } else {
            None
        };
        format!(
            "{:x}",
            Sha256::digest(json!([method, essence(params), hello]).to_string())
        )
    }

    fn keep(&mut self, key: String, body: Value) {
        let (existing, _, _) = read(&self.path, &self.fingerprint);
        self.known.extend(existing);
        if self.known.len() >= MOST {
            self.known.clear();
        }
        if let Some(tools) = body["result"]["tools"].as_array() {
            self.tools_count = tools.len();
        }
        self.updated_at = now_secs();
        self.known.insert(key, body);
        let file = json!({
            "fingerprint": self.fingerprint,
            "toolsCount": self.tools_count,
            "updatedAt": self.updated_at,
            "answers": self.known,
        });
        let _ = write_atomic(&self.path, file.to_string().as_bytes());
    }
}

/// Deterministic cache fingerprint: command + args + sorted env KEY NAMES ONLY + optional binary mtime + cwd hash.
/// Environment variable VALUES are never included or persisted.
pub(crate) fn fingerprint(
    command: &str,
    args: &[String],
    env_keys: &[String],
    cwd: Option<&Path>,
) -> String {
    let mut keys: Vec<&str> = env_keys.iter().map(String::as_str).collect();
    keys.sort_unstable();
    keys.dedup();
    let mtime = std::fs::metadata(command)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs());
    let cwd_hash = cwd.map(|p| format!("{:x}", Sha256::digest(p.to_string_lossy().as_bytes())));
    format!(
        "{:x}",
        Sha256::digest(
            json!({
                "command": command,
                "args": args,
                "envKeys": keys,
                "mtime": mtime,
                "cwdHash": cwd_hash,
            })
            .to_string()
        )
    )
}

fn essence(params: &Value) -> Value {
    let mut params = params.clone();
    if let Some(fields) = params.as_object_mut() {
        fields.remove("clientInfo");
        fields.remove("_meta");
    }
    if params.as_object().is_some_and(serde_json::Map::is_empty) {
        Value::Null
    } else {
        params
    }
}

fn worth_keeping(line: &str) -> Option<Value> {
    let answer: Value = serde_json::from_str(line).ok()?;
    if answer["error"]["code"] == NO_SUCH_METHOD {
        return Some(json!({ "error": answer["error"] }));
    }
    let result = answer.get("result")?;
    let greeting = result["protocolVersion"].is_string();
    let tools = result["tools"].as_array().is_some_and(|t| !t.is_empty())
        && result["nextCursor"].is_null();
    (greeting || tools).then(|| json!({ "result": result }))
}

fn unknown_tool_error(line: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(line) else {
        return false;
    };
    let Some(err) = v.get("error") else {
        return false;
    };
    let code = err["code"].as_i64().unwrap_or(0);
    if code == NO_SUCH_METHOD {
        return true;
    }
    if code == INVALID_PARAMS {
        let msg = err["message"].as_str().unwrap_or("").to_ascii_lowercase();
        return msg.contains("unknown tool") || msg.contains("not found");
    }
    false
}

fn read(path: &Path, fingerprint: &str) -> (BTreeMap<String, Value>, usize, u64) {
    let file: Value = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    if file["fingerprint"].as_str() != Some(fingerprint) {
        return (BTreeMap::new(), 0, 0);
    }
    let tools_count = file["toolsCount"].as_u64().unwrap_or(0) as usize;
    let updated_at = file["updatedAt"].as_u64().unwrap_or(0);
    let answers = file["answers"]
        .as_object()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|(_, body)| body["result"].is_object() || body["error"].is_object())
        .collect();
    (answers, tools_count, updated_at)
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
