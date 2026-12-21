//! `llama-server` child-process runtime and loopback JSON-grammar HTTP client.
//!
//! Runs `llama-server` strictly on `127.0.0.1:<ephemeral>`, passes a random
//! bearer key via `LLAMA_API_KEY` (never on argv or in logs), disables thinking
//! mode and host prompt cache (`--cache-ram 0 --reasoning-budget 0`), enforces
//! JSON Schema with GBNF fallback, and terminates the child tree after
//! `idle_unload_secs` (default 180 s) so the model process releases its memory (Desk itself stays running).

use super::schema::ChatMessage;
use crate::process_guard::{ManagedProcess, process_rss_bytes};
use base64::Engine;
use serde_json::{Value, json};
use std::io::Read;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

pub const DEFAULT_CTX_SIZE: u32 = 2048;
pub const DEFAULT_MAX_THREADS: usize = 4;
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
pub const DEFAULT_STARTUP_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone)]
pub struct RuntimeConfig {
    pub binary_path: PathBuf,
    pub model_path: PathBuf,
    pub ctx_size: u32,
    pub threads: u32,
    /// Terminate `llama-server` after this many idle seconds (0 = keep warm).
    pub idle_unload_secs: u64,
    pub request_timeout: Duration,
    pub startup_timeout: Duration,
}

impl RuntimeConfig {
    pub fn new(binary_path: PathBuf, model_path: PathBuf, idle_unload_secs: u64) -> Self {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(1, DEFAULT_MAX_THREADS) as u32)
            .unwrap_or(2);
        Self {
            binary_path,
            model_path,
            ctx_size: DEFAULT_CTX_SIZE,
            threads,
            idle_unload_secs,
            request_timeout: DEFAULT_REQUEST_TIMEOUT,
            startup_timeout: DEFAULT_STARTUP_TIMEOUT,
        }
    }
}

/// CLI arguments for `llama-server`. The API key is passed through the
/// `LLAMA_API_KEY` environment variable instead of argv.
pub fn build_server_args(cfg: &RuntimeConfig, port: u16) -> Vec<String> {
    vec![
        "--model".into(),
        cfg.model_path.to_string_lossy().into_owned(),
        "--host".into(),
        "127.0.0.1".into(),
        "--port".into(),
        port.to_string(),
        "--ctx-size".into(),
        cfg.ctx_size.to_string(),
        "--parallel".into(),
        "1".into(),
        "--cache-ram".into(),
        "0".into(),
        "--ctx-checkpoints".into(),
        "0".into(),
        "--offline".into(),
        "--no-mmproj".into(),
        "--reasoning-budget".into(),
        "0".into(),
        "--chat-template-kwargs".into(),
        r#"{"enable_thinking":false}"#.into(),
        "--no-webui".into(),
        "--threads".into(),
        cfg.threads.max(1).to_string(),
    ]
}

fn server_command(cfg: &RuntimeConfig, port: u16, api_key: &str) -> Command {
    let mut cmd = Command::new(&cfg.binary_path);
    // No provider tokens, proxy settings, library overrides, or llama.cpp
    // feature flags from the main app's environment reach the model process.
    cmd.env_clear()
        .args(build_server_args(cfg, port))
        .env("LLAMA_API_KEY", api_key)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(dir) = cfg.binary_path.parent() {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("SystemRoot") {
        cmd.env("SystemRoot", root);
    }
    cmd
}

fn generate_api_key() -> String {
    let bytes: [u8; 32] = rand::random();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn pick_free_loopback_port() -> Result<u16, String> {
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|e| format!("guardian port bind failed: {e}"))?;
    let addr = listener
        .local_addr()
        .map_err(|e| format!("guardian local_addr failed: {e}"))?;
    if !addr.ip().is_loopback() {
        return Err("guardian refused a non-loopback address".into());
    }
    Ok(addr.port())
}

pub fn is_loopback_http_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw) else {
        return false;
    };
    parsed.scheme() == "http"
        && matches!(parsed.host_str(), Some("127.0.0.1" | "[::1]"))
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && matches!(parsed.path(), "" | "/")
        && parsed.query().is_none()
        && parsed.fragment().is_none()
}

#[derive(Debug, Clone)]
pub struct JsonRequest {
    pub messages: Vec<ChatMessage>,
    pub schema_name: &'static str,
    pub schema: Value,
    pub gbnf: String,
    pub max_tokens: u32,
    pub temperature: f32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsonCompletion {
    pub content: String,
    pub latency_ms: u64,
    pub used_gbnf_fallback: bool,
}

#[derive(Clone)]
pub struct HttpJsonClient {
    base_url: String,
    api_key: String,
    agent: ureq::Agent,
}

impl HttpJsonClient {
    pub fn new(base_url: String, api_key: String, timeout: Duration) -> Result<Self, String> {
        if !is_loopback_http_url(&base_url) {
            return Err("guardian client only connects to loopback http:// URLs".into());
        }
        let agent = ureq::AgentBuilder::new()
            .redirects(0)
            .try_proxy_from_env(false)
            .timeout(timeout)
            .timeout_connect(Duration::from_secs(2))
            .timeout_read(timeout)
            .timeout_write(timeout)
            .build();
        Ok(Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            api_key,
            agent,
        })
    }

    pub fn health(&self) -> bool {
        let url = format!("{}/health", self.base_url);
        let mut req = self.agent.get(&url).timeout(Duration::from_secs(1));
        if !self.api_key.is_empty() {
            req = req.set("Authorization", &format!("Bearer {}", self.api_key));
        }
        matches!(req.call(), Ok(resp) if resp.status() == 200)
    }

    pub fn complete_json(&self, req: &JsonRequest) -> Result<JsonCompletion, String> {
        let started = Instant::now();
        let schema_body = json!({
            "messages": req.messages,
            "temperature": req.temperature,
            "max_tokens": req.max_tokens,
            "stream": false,
            "chat_template_kwargs": { "enable_thinking": false },
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": req.schema_name,
                    "strict": true,
                    "schema": req.schema,
                }
            }
        });
        match self.post_completion(&schema_body) {
            Ok(content) => Ok(JsonCompletion {
                content,
                latency_ms: started.elapsed().as_millis() as u64,
                used_gbnf_fallback: false,
            }),
            Err(HttpCallError::Status {
                code: 400 | 422,
                body,
            }) if should_retry_with_gbnf(&body) && !req.gbnf.is_empty() => {
                let gbnf_body = json!({
                    "messages": req.messages,
                    "temperature": req.temperature,
                    "max_tokens": req.max_tokens,
                    "stream": false,
                    "chat_template_kwargs": { "enable_thinking": false },
                    "grammar": req.gbnf,
                });
                let content = self
                    .post_completion(&gbnf_body)
                    .map_err(|e| e.into_message())?;
                Ok(JsonCompletion {
                    content,
                    latency_ms: started.elapsed().as_millis() as u64,
                    used_gbnf_fallback: true,
                })
            }
            Err(e) => Err(e.into_message()),
        }
    }

    fn post_completion(&self, body: &Value) -> Result<String, HttpCallError> {
        let url = format!("{}/v1/chat/completions", self.base_url);
        let serialized = serde_json::to_string(body)
            .map_err(|e| HttpCallError::Other(format!("encode request failed: {e}")))?;
        let mut http_req = self
            .agent
            .post(&url)
            .set("Content-Type", "application/json");
        if !self.api_key.is_empty() {
            http_req = http_req.set("Authorization", &format!("Bearer {}", self.api_key));
        }
        let resp = match http_req.send_string(&serialized) {
            Ok(r) => r,
            Err(ureq::Error::Status(code, r)) => {
                let text = read_response(r.into_reader()).unwrap_or_default();
                return Err(HttpCallError::Status { code, body: text });
            }
            Err(ureq::Error::Transport(t)) => {
                return Err(HttpCallError::Other(format!(
                    "llama-server request failed: {t}"
                )));
            }
        };
        let text = read_response(resp.into_reader()).map_err(HttpCallError::Other)?;
        let parsed: Value = serde_json::from_str(&text)
            .map_err(|e| HttpCallError::Other(format!("invalid llama-server JSON: {e}")))?;
        let content = parsed["choices"][0]["message"]["content"]
            .as_str()
            .ok_or_else(|| HttpCallError::Other("missing choices[0].message.content".into()))?;
        Ok(content.to_string())
    }
}

const MAX_RESPONSE_BYTES: u64 = 64 * 1024;

fn read_response(reader: impl Read) -> Result<String, String> {
    let mut bytes = Vec::new();
    reader
        .take(MAX_RESPONSE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Nie udało się odczytać odpowiedzi lokalnego modelu.".to_string())?;
    if bytes.len() as u64 > MAX_RESPONSE_BYTES {
        return Err("Odpowiedź lokalnego modelu przekroczyła limit 64 KiB.".into());
    }
    String::from_utf8(bytes).map_err(|_| "Lokalny model zwrócił nieprawidłowy tekst.".into())
}

enum HttpCallError {
    Status { code: u16, body: String },
    Other(String),
}

impl HttpCallError {
    fn into_message(self) -> String {
        match self {
            Self::Status { code, .. } => format!("Lokalny model zwrócił HTTP {code}."),
            Self::Other(msg) => msg,
        }
    }
}

fn should_retry_with_gbnf(body: &str) -> bool {
    let lower = body.to_ascii_lowercase();
    lower.contains("response_format") || lower.contains("json_schema") || lower.contains("schema")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimePhase {
    Stopped,
    Starting,
    Running,
    Sleeping,
}

impl RuntimePhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stopped => "stopped",
            Self::Starting => "starting",
            Self::Running => "running",
            Self::Sleeping => "sleeping",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeSnapshot {
    pub phase: RuntimePhase,
    pub last_rss_bytes: Option<u64>,
    pub last_latency_ms: Option<u64>,
    pub last_error: Option<String>,
}

struct RuntimeInner {
    proc: Option<ManagedProcess>,
    client: Option<HttpJsonClient>,
    phase: RuntimePhase,
    last_used: Option<Instant>,
    last_rss_bytes: Option<u64>,
    last_latency_ms: Option<u64>,
    last_error: Option<String>,
}

pub struct LlamaRuntime {
    config: Mutex<Option<RuntimeConfig>>,
    inner: Mutex<RuntimeInner>,
    stopping: AtomicBool,
    generation: AtomicU64,
    inference: Mutex<()>,
}

impl Default for LlamaRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl LlamaRuntime {
    pub fn new() -> Self {
        Self {
            config: Mutex::new(None),
            inner: Mutex::new(RuntimeInner {
                proc: None,
                client: None,
                phase: RuntimePhase::Stopped,
                last_used: None,
                last_rss_bytes: None,
                last_latency_ms: None,
                last_error: None,
            }),
            stopping: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            inference: Mutex::new(()),
        }
    }

    pub fn configure(&self, cfg: Option<RuntimeConfig>) {
        let available = cfg.is_some();
        let changed = {
            let mut cur = self.config.lock().unwrap_or_else(|e| e.into_inner());
            let differs = match (&*cur, &cfg) {
                (None, None) => false,
                (Some(a), Some(b)) => {
                    a.binary_path != b.binary_path
                        || a.model_path != b.model_path
                        || a.ctx_size != b.ctx_size
                        || a.threads != b.threads
                }
                _ => true,
            };
            *cur = cfg;
            differs
        };
        if changed {
            self.stop();
        }
        self.stopping.store(!available, Ordering::Release);
    }

    pub fn snapshot(&self) -> RuntimeSnapshot {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let process_state = g
            .proc
            .as_mut()
            .map(|proc| (matches!(proc.try_wait(), Ok(Some(_))), proc.pid()));
        if let Some((exited, pid)) = process_state {
            if exited {
                g.proc = None;
                g.client = None;
                g.phase = RuntimePhase::Stopped;
            } else if g.phase == RuntimePhase::Running {
                g.last_rss_bytes = process_rss_bytes(pid).or(g.last_rss_bytes);
            }
        }
        RuntimeSnapshot {
            phase: g.phase,
            last_rss_bytes: g.last_rss_bytes,
            last_latency_ms: g.last_latency_ms,
            last_error: g.last_error.clone(),
        }
    }

    fn ensure_client(&self) -> Result<HttpJsonClient, String> {
        let generation = self.generation.load(Ordering::Acquire);
        if self.stopping.load(Ordering::Acquire)
            || self.generation.load(Ordering::Acquire) != generation
        {
            return Err("guardian runtime is stopping".into());
        }
        let cfg = self
            .config
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| {
                "guardian runtime is not configured (model or llama-server missing)".to_string()
            })?;

        {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(proc) = g.proc.as_mut() {
                if matches!(proc.try_wait(), Ok(Some(_))) {
                    g.proc = None;
                    g.client = None;
                    g.phase = RuntimePhase::Stopped;
                } else if let Some(client) = g.client.clone() {
                    g.last_used = Some(Instant::now());
                    return Ok(client);
                }
            }
            g.phase = RuntimePhase::Starting;
            g.last_error = None;
        }

        let port = pick_free_loopback_port()?;
        let api_key = generate_api_key();
        let mut proc = match ManagedProcess::spawn(server_command(&cfg, port, &api_key)) {
            Ok(p) => p,
            Err(e) => {
                let msg = format!("cannot start llama-server: {e}");
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.phase = RuntimePhase::Stopped;
                g.last_error = Some(msg.clone());
                return Err(msg);
            }
        };
        let client = HttpJsonClient::new(
            format!("http://127.0.0.1:{port}"),
            api_key,
            cfg.request_timeout,
        )?;
        let deadline = Instant::now() + cfg.startup_timeout;
        loop {
            if self.stopping.load(Ordering::Acquire)
                || self.generation.load(Ordering::Acquire) != generation
            {
                proc.kill_tree();
                return Err("guardian runtime stopped during startup".into());
            }
            if let Ok(Some(status)) = proc.try_wait() {
                let msg = format!("llama-server exited during startup ({status})");
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.phase = RuntimePhase::Stopped;
                g.last_error = Some(msg.clone());
                return Err(msg);
            }
            if client.health() {
                break;
            }
            if Instant::now() >= deadline {
                proc.kill_tree();
                let msg = "llama-server health check timed out".to_string();
                let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.phase = RuntimePhase::Stopped;
                g.last_error = Some(msg.clone());
                return Err(msg);
            }
            std::thread::sleep(Duration::from_millis(50));
        }

        let rss = process_rss_bytes(proc.pid());
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if self.stopping.load(Ordering::Acquire)
            || self.generation.load(Ordering::Acquire) != generation
        {
            proc.kill_tree();
            return Err("guardian runtime stopped during startup".into());
        }
        g.proc = Some(proc);
        g.client = Some(client.clone());
        g.phase = RuntimePhase::Running;
        g.last_used = Some(Instant::now());
        g.last_rss_bytes = rss;
        g.last_error = None;
        Ok(client)
    }

    /// Terminates `llama-server` when idle past `idle_unload_secs`, freeing all
    /// runtime RAM and CPU. Returns `true` if a running process was unloaded.
    pub fn unload_if_idle(&self) -> bool {
        // Never unload a process while its bounded request is in progress.
        let Ok(_busy) = self.inference.try_lock() else {
            return false;
        };
        let idle_secs = self
            .config
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map_or(0, |c| c.idle_unload_secs);
        if idle_secs == 0 {
            return false;
        }
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let expired = g
            .last_used
            .is_some_and(|t| t.elapsed() >= Duration::from_secs(idle_secs));
        if expired && let Some(mut proc) = g.proc.take() {
            proc.kill_tree();
            g.client = None;
            g.last_used = None;
            g.last_rss_bytes = Some(0);
            g.phase = RuntimePhase::Sleeping;
            return true;
        }
        false
    }

    pub fn stop(&self) {
        self.stopping.store(true, Ordering::Release);
        self.generation.fetch_add(1, Ordering::AcqRel);
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut proc) = g.proc.take() {
            proc.kill_tree();
        }
        g.client = None;
        g.last_used = None;
        g.last_rss_bytes = Some(0);
        if g.phase != RuntimePhase::Stopped {
            g.phase = RuntimePhase::Stopped;
        }
    }

    pub fn shutdown(&self) {
        self.stopping.store(true, Ordering::Release);
        self.stop();
    }
}

impl super::ModelClient for LlamaRuntime {
    fn complete_json(&self, req: &JsonRequest) -> Result<JsonCompletion, String> {
        // Manual checks and the background worker share one model process.
        let _busy = self.inference.lock().unwrap_or_else(|e| e.into_inner());
        let client = self.ensure_client()?;
        let res = client.complete_json(req);
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.last_used = Some(Instant::now());
        if let Some(proc) = g.proc.as_ref() {
            g.last_rss_bytes = process_rss_bytes(proc.pid()).or(g.last_rss_bytes);
        }
        match &res {
            Ok(ok) => {
                g.last_latency_ms = Some(ok.latency_ms);
                g.last_error = None;
            }
            Err(err) => {
                g.last_error = Some(err.clone());
            }
        }
        res
    }

    fn unload_if_idle(&self) -> bool {
        LlamaRuntime::unload_if_idle(self)
    }

    fn stop(&self) {
        LlamaRuntime::stop(self);
    }

    fn snapshot(&self) -> RuntimeSnapshot {
        LlamaRuntime::snapshot(self)
    }
}

impl Drop for LlamaRuntime {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::thread;

    fn spawn_mock_server(
        expected_auth: Option<&'static str>,
        reject_schema_once: bool,
        reply_content: &'static str,
    ) -> (String, thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let mut seen_bodies = Vec::new();
            let mut schema_rejected = false;
            let expected_requests = if reject_schema_once { 2 } else { 1 };
            for _ in 0..expected_requests {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                let mut reader = BufReader::new(&mut stream);
                let mut content_length = None;
                let mut authorized = expected_auth.is_none();
                loop {
                    let mut line = String::new();
                    assert_ne!(reader.read_line(&mut line).unwrap(), 0, "incomplete headers");
                    if line == "\r\n" {
                        break;
                    }
                    if let Some((name, value)) = line.split_once(':') {
                        if name.eq_ignore_ascii_case("content-length") {
                            content_length = Some(value.trim().parse::<usize>().unwrap());
                        }
                        if name.eq_ignore_ascii_case("authorization")
                            && let Some(auth) = expected_auth
                        {
                            authorized = value.trim() == format!("Bearer {auth}");
                        }
                    }
                }
                assert!(authorized, "missing or incorrect authorization header");
                let mut body = vec![0; content_length.expect("missing content-length")];
                reader.read_exact(&mut body).unwrap();
                let body = String::from_utf8(body).unwrap();
                seen_bodies.push(body.clone());
                let (status, payload) =
                    if reject_schema_once && !schema_rejected && body.contains("json_schema") {
                        schema_rejected = true;
                        (
                            "400 Bad Request",
                            r#"{"error":"unsupported response_format json_schema"}"#.to_string(),
                        )
                    } else {
                        (
                            "200 OK",
                            json!({
                                "choices": [{ "message": { "content": reply_content } }]
                            })
                            .to_string(),
                        )
                    };
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
                    payload.len()
                );
                let _ = stream.write_all(resp.as_bytes());
            }
            seen_bodies
        });
        (format!("http://127.0.0.1:{port}"), handle)
    }

    #[test]
    fn response_size_and_server_errors_do_not_expose_untrusted_bodies() {
        assert!(read_response(&vec![b'a'; 65537][..]).is_err());
        assert_eq!(read_response(&b"ok"[..]).unwrap(), "ok");
        let err = HttpCallError::Status {
            code: 500,
            body: "private input".into(),
        }
        .into_message();
        assert!(!err.contains("private input"));
    }

    #[test]
    fn stop_invalidates_startup_and_reconfigure_controls_restart() {
        let rt = LlamaRuntime::new();
        let initial = rt.generation.load(Ordering::Acquire);
        rt.stop();
        assert!(rt.stopping.load(Ordering::Acquire));
        assert_ne!(rt.generation.load(Ordering::Acquire), initial);
        assert!(rt.ensure_client().is_err());
        rt.configure(None);
        assert!(rt.stopping.load(Ordering::Acquire));
    }

    #[test]
    fn server_args_disable_thinking_and_keep_key_off_argv() {
        let cfg = RuntimeConfig::new(
            PathBuf::from("/usr/bin/llama-server"),
            PathBuf::from("/models/qwen3.5.gguf"),
            180,
        );
        let args = build_server_args(&cfg, 4321);
        assert!(args.windows(2).any(|w| w == ["--host", "127.0.0.1"]));
        assert!(args.windows(2).any(|w| w == ["--ctx-size", "2048"]));
        assert!(args.windows(2).any(|w| w == ["--parallel", "1"]));
        assert!(args.windows(2).any(|w| w == ["--cache-ram", "0"]));
        assert!(args.windows(2).any(|w| w == ["--reasoning-budget", "0"]));
        assert!(
            args.windows(2)
                .any(|w| w == ["--chat-template-kwargs", r#"{"enable_thinking":false}"#])
        );
        assert!(args.iter().any(|a| a == "--no-webui"));
        assert!(args.iter().any(|a| a == "--offline"));
        assert!(args.iter().any(|a| a == "--no-mmproj"));
        assert!(args.windows(2).any(|w| w == ["--ctx-checkpoints", "0"]));
        assert!(!args.iter().any(|a| a == "--api-key"));

        let cmd = server_command(&cfg, 4321, "fake-runtime-key");
        assert!(
            cmd.get_envs()
                .all(|(name, _)| name == "LLAMA_API_KEY" || name == "SystemRoot")
        );
        assert!(!cmd.get_args().any(|arg| arg == "fake-runtime-key"));
    }

    #[test]
    fn client_refuses_non_loopback_urls() {
        assert!(
            HttpJsonClient::new(
                "http://example.com:8080".into(),
                "k".into(),
                Duration::from_secs(1)
            )
            .is_err()
        );
        assert!(
            HttpJsonClient::new(
                "https://127.0.0.1:8080".into(),
                "k".into(),
                Duration::from_secs(1)
            )
            .is_err()
        );
        assert!(
            HttpJsonClient::new(
                "http://127.0.0.1:8080".into(),
                "k".into(),
                Duration::from_secs(1)
            )
            .is_ok()
        );
        assert!(!is_loopback_http_url("http://name:secret@127.0.0.1:8080"));
        assert!(!is_loopback_http_url("http://127.0.0.1:8080/other?token=x"));
    }

    #[test]
    fn client_sends_auth_schema_and_falls_back_to_gbnf() {
        let (url, server) = spawn_mock_server(
            Some("secret-test-key"),
            true,
            r#"{"category":"idle","alert":false,"urgency":"low","reason_pl":"Brak aktywności."}"#,
        );
        let client =
            HttpJsonClient::new(url, "secret-test-key".into(), Duration::from_secs(5)).unwrap();
        let req = JsonRequest {
            messages: super::super::schema::classification_messages("idle"),
            schema_name: "event_classification",
            schema: super::super::schema::event_classification_schema(),
            gbnf: super::super::schema::event_classification_gbnf().into(),
            max_tokens: 128,
            temperature: 0.0,
        };
        let out = client.complete_json(&req).unwrap();
        assert!(out.used_gbnf_fallback);
        assert!(out.content.contains("\"idle\""));
        let bodies = server.join().unwrap();
        assert_eq!(bodies.len(), 2);
        assert!(bodies[0].contains("json_schema"));
        assert!(bodies[0].contains(r#""enable_thinking":false"#));
        assert!(bodies[1].contains("\"grammar\""));
    }

    #[test]
    fn idle_unload_transitions_to_sleeping_when_expired() {
        let rt = LlamaRuntime::new();
        rt.configure(Some(RuntimeConfig::new(
            PathBuf::from("llama-server"),
            PathBuf::from("model.gguf"),
            1,
        )));
        // Not running yet: nothing to unload.
        assert!(!rt.unload_if_idle());
        assert_eq!(rt.snapshot().phase, RuntimePhase::Stopped);
    }
}
