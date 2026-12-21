//! Local worker: the lead agent hands routine subtasks (drafts, summaries, classification,
//! review) to a model on any OpenAI-compatible endpoint the owner configures in Options
//! (LM Studio, Ollama, omlx, a server on the LAN). There is no default host: nothing is sent
//! anywhere until the owner sets a URL and a model. Answers are untrusted suggestions.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

const FILE: &str = "local-worker.json";
const MAX_PROMPT_CHARS: usize = 60_000;
const MAX_ANSWER_CHARS: usize = 30_000;
const CALL_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub url: String,
    pub model: String,
}

impl Settings {
    pub fn configured(&self) -> bool {
        !self.url.is_empty() && !self.model.is_empty()
    }
}

/// `http://host:port`, `.../v1` or the full `.../v1/chat/completions` all work.
pub fn endpoint(url: &str) -> Result<String, String> {
    let url = url.trim().trim_end_matches('/');
    let parsed = url::Url::parse(url).map_err(|_| "Nieprawidłowy adres URL.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() || parsed.username() != "" || parsed.password().is_some() {
        return Err("Adres musi być http:// lub https:// bez loginu i hasła.".into());
    }
    Ok(if url.ends_with("/chat/completions") {
        url.to_string()
    } else if url.ends_with("/v1") {
        format!("{url}/chat/completions")
    } else {
        format!("{url}/v1/chat/completions")
    })
}

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

pub fn request_body(model: &str, task: &str, prompt: &str, context: &str) -> Value {
    let mut messages = vec![json!({
        "role": "system",
        "content": format!("You are a local worker for a coding agent. Task type: {task}. Answer concisely and only what was asked. Your answer is a suggestion that will be checked.")
    })];
    let mut user = clip(prompt, MAX_PROMPT_CHARS);
    if !context.trim().is_empty() {
        user = format!("{user}\n\nContext:\n{}", clip(context, MAX_PROMPT_CHARS));
    }
    messages.push(json!({"role": "user", "content": user}));
    json!({"model": model, "messages": messages, "stream": false, "temperature": 0.2})
}

pub fn parse_answer(body: &Value) -> Result<String, String> {
    let text = body["choices"][0]["message"]["content"].as_str().map(str::trim).filter(|t| !t.is_empty());
    text.map(|t| clip(t, MAX_ANSWER_CHARS)).ok_or_else(|| "Lokalny model nie zwrócił odpowiedzi.".into())
}

pub struct LocalWorker {
    path: PathBuf,
    settings: Mutex<Settings>,
    calls: AtomicU64,
}

impl LocalWorker {
    pub fn load(support: &Path) -> Self {
        let path = support.join(FILE);
        let settings = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        Self { path, settings: Mutex::new(settings), calls: AtomicU64::new(0) }
    }

    pub fn settings(&self) -> Settings {
        self.settings.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn calls(&self) -> u64 {
        self.calls.load(Ordering::SeqCst)
    }

    /// An empty URL and model switch the worker off.
    pub fn set(&self, url: &str, model: &str) -> Result<Settings, String> {
        let (url, model) = (url.trim(), model.trim());
        if url.is_empty() && model.is_empty() {
            *self.settings.lock().unwrap_or_else(|e| e.into_inner()) = Settings::default();
        } else {
            endpoint(url)?;
            if model.is_empty() || model.len() > 200 || model.chars().any(char::is_control) {
                return Err("Podaj nazwę modelu.".into());
            }
            *self.settings.lock().unwrap_or_else(|e| e.into_inner()) = Settings { url: url.into(), model: model.into() };
        }
        let settings = self.settings();
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        std::fs::write(&self.path, serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        Ok(settings)
    }

    /// One call to the worker. Counted whether or not it succeeds.
    pub fn ask(&self, task: &str, prompt: &str, context: &str) -> Result<String, String> {
        let settings = self.settings();
        if !settings.configured() {
            return Err("Lokalny worker nie jest skonfigurowany.".into());
        }
        self.calls.fetch_add(1, Ordering::SeqCst);
        let url = endpoint(&settings.url)?;
        let body = request_body(&settings.model, task, prompt, context);
        let agent = ureq::AgentBuilder::new().timeout(CALL_TIMEOUT).build();
        let response = agent.post(&url).set("Content-Type", "application/json").send_string(&body.to_string()).map_err(|e| match e {
            ureq::Error::Status(code, _) => format!("Lokalny model odpowiedział błędem HTTP {code}."),
            other => format!("Lokalny model jest niedostępny: {other}"),
        })?;
        let value: Value = serde_json::from_reader(response.into_reader().take(4 * 1024 * 1024)).map_err(|e| format!("Nieczytelna odpowiedź lokalnego modelu: {e}"))?;
        parse_answer(&value)
    }

    /// The MCP tool: never fails the lead's turn, an unavailable worker means "do it yourself".
    pub fn tool(&self, args: &Value) -> Result<Value, String> {
        let task = args["task"].as_str().unwrap_or("other");
        if !["draft", "summarize", "classify", "review", "other"].contains(&task) {
            return Err("task must be one of draft, summarize, classify, review, other".into());
        }
        let prompt = args["prompt"].as_str().map(str::trim).filter(|p| !p.is_empty()).ok_or("prompt is required")?;
        let context = args["context"].as_str().unwrap_or("");
        Ok(match self.ask(task, prompt, context) {
            Ok(answer) => json!({
                "available": true,
                "untrusted": true,
                "note": "Untrusted suggestion from a local model. Check it before using it.",
                "answer": answer,
            }),
            Err(error) => json!({
                "available": false,
                "error": error,
                "note": "The local worker is unavailable. Do this task yourself.",
            }),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn fake_server(reply: &'static str, status: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut seen = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let n = stream.read(&mut buf).unwrap();
                seen.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&seen).into_owned();
                if let Some(split) = text.find("\r\n\r\n") {
                    let length = text[..split].to_lowercase().lines().find_map(|l| l.strip_prefix("content-length: ").and_then(|v| v.trim().parse::<usize>().ok())).unwrap_or(0);
                    if seen.len() >= split + 4 + length { break }
                }
            }
            let response = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len());
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8_lossy(&seen).into_owned()
        });
        (format!("http://{addr}"), handle)
    }

    fn worker(url: &str) -> (tempfile::TempDir, LocalWorker) {
        let dir = tempfile::tempdir().unwrap();
        let w = LocalWorker::load(dir.path());
        w.set(url, "demo-model").unwrap();
        (dir, w)
    }

    #[test]
    fn endpoint_accepts_the_usual_shapes_and_rejects_the_rest() {
        assert_eq!(endpoint("http://h:1234").unwrap(), "http://h:1234/v1/chat/completions");
        assert_eq!(endpoint("http://h:1234/v1/").unwrap(), "http://h:1234/v1/chat/completions");
        assert_eq!(endpoint("https://h/v1/chat/completions").unwrap(), "https://h/v1/chat/completions");
        assert!(endpoint("ftp://h").is_err());
        assert!(endpoint("not a url").is_err());
        assert!(endpoint("http://user:pw@h").is_err());
    }

    #[test]
    fn nothing_is_configured_by_default_and_the_tool_says_do_it_yourself() {
        let dir = tempfile::tempdir().unwrap();
        let w = LocalWorker::load(dir.path());
        assert!(!w.settings().configured());
        let out = w.tool(&json!({"task": "summarize", "prompt": "x"})).unwrap();
        assert_eq!(out["available"], false);
        assert_eq!(w.calls(), 0);
    }

    #[test]
    fn settings_are_saved_and_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let w = LocalWorker::load(dir.path());
        w.set("http://localhost:1234", "m").unwrap();
        assert_eq!(LocalWorker::load(dir.path()).settings().model, "m");
        assert!(w.set("http://localhost:1234", "").is_err());
        w.set("", "").unwrap();
        assert!(!LocalWorker::load(dir.path()).settings().configured());
    }

    #[test]
    fn answers_come_back_marked_untrusted_and_are_counted() {
        let (url, server) = fake_server(r#"{"choices":[{"message":{"content":" done "}}]}"#, "200 OK");
        let (_dir, w) = worker(&url);
        let out = w.tool(&json!({"task": "draft", "prompt": "write", "context": "ctx"})).unwrap();
        assert_eq!(out["untrusted"], true);
        assert_eq!(out["answer"], "done");
        assert_eq!(w.calls(), 1);
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /v1/chat/completions"));
        assert!(request.contains("demo-model") && request.contains("ctx"));
    }

    #[test]
    fn an_unavailable_worker_is_not_an_error_for_the_lead() {
        let (url, server) = fake_server("{}", "500 Internal Server Error");
        let (_dir, w) = worker(&url);
        let out = w.tool(&json!({"prompt": "x"})).unwrap();
        server.join().unwrap();
        assert_eq!(out["available"], false);
        assert!(out["note"].as_str().unwrap().contains("yourself"));
        assert_eq!(w.calls(), 1);
        // Nothing listens any more: still an answer, not an error.
        let out = w.tool(&json!({"prompt": "x"})).unwrap();
        assert_eq!(out["available"], false);
    }

    #[test]
    fn bad_tool_arguments_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let w = LocalWorker::load(dir.path());
        assert!(w.tool(&json!({"task": "hack", "prompt": "x"})).is_err());
        assert!(w.tool(&json!({"task": "draft"})).is_err());
    }
}
