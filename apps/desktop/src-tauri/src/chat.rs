//! Headless agent chats. One reader per CLI process sends ordered chat://event
//! payloads to the main webview. Claude accepts successive JSON lines, whereas
//! Codex reads to EOF and resumes its thread in a new process for each turn.

mod parse;

use parse::Turn;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, Weak, mpsc};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Claude,
    Codex,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    Yolo,
    Ask,
    /// Edits inside the working folder, nothing outside it (workflow worktree nodes).
    Edit,
    Read,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum ChatEvent {
    TurnStart,
    /// A message the owner wrote in the terminal of a tile in chat view (mirror.rs).
    UserMessage {
        text: String,
    },
    /// The tile's terminal moved to another conversation: start the chat over (mirror.rs).
    Reset,
    TextDelta {
        text: String,
    },
    ThinkingDelta {
        text: String,
    },
    ToolCall {
        id: String,
        name: String,
        input: String,
    },
    ToolResult {
        id: String,
        ok: bool,
        output: String,
    },
    SubagentStart {
        parent_tool_id: String,
        agent: String,
    },
    SubagentEnd {
        parent_tool_id: String,
        agent: String,
    },
    PermissionRequest {
        id: String,
        tool: String,
        summary: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
        /// Scope of the rule "always" would add (`Tool(scope)`); `None` = "always" is not offered.
        #[serde(skip_serializing_if = "Option::is_none")]
        always_rule: Option<String>,
    },
    PermissionCancelled {
        id: String,
    },
    Usage {
        input_tokens: u64,
        output_tokens: u64,
        context_used: Option<u64>,
        context_limit: Option<u64>,
    },
    TurnEnd {
        session_id: Option<String>,
        interrupted: bool,
    },
    Error {
        message: String,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Payload<'a> {
    chat_id: &'a str,
    #[serde(flatten)]
    event: ChatEvent,
}

pub(crate) struct Config {
    pub agent: Agent,
    pub program: PathBuf,
    pub cwd: PathBuf,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission: Permission,
    /// Extra environment of the agent process (account selection).
    pub env: Vec<(String, String)>,
}

const EFFORTS: [&str; 6] = ["minimal", "low", "medium", "high", "xhigh", "max"];

/// Values that reach the CLI as option values must never parse as flags: model
/// names are plain identifiers, effort one of the known levels, session ids
/// (resume) start with a letter or digit.
fn valid_model(model: &str) -> bool {
    let ok = |c: char| c.is_ascii_alphanumeric() || "._:/[]@-".contains(c);
    (1..=100).contains(&model.len())
        && model.starts_with(|c: char| c.is_ascii_alphanumeric())
        && model.chars().all(ok)
}

fn valid_session(id: &str) -> bool {
    (1..=100).contains(&id.len())
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

impl Config {
    /// Reject option-like model/effort values before anything is spawned.
    pub(crate) fn validate(&self) -> Result<(), String> {
        if let Some(model) = &self.model
            && !valid_model(model)
        {
            return Err(format!("Invalid model name: {model:?}"));
        }
        if let Some(effort) = &self.effort
            && !EFFORTS.contains(&effort.as_str())
        {
            return Err(format!("Invalid effort: {effort:?}"));
        }
        Ok(())
    }
}

/// Mask secrets in agent diagnostics before they leave the process: URL
/// credentials, `secret=value` pairs, bearer tokens and well-known key shapes.
fn redact(text: &str) -> String {
    const SECRET_KEYS: [&str; 8] = [
        "token", "secret", "password", "passwd", "apikey", "api_key", "auth", "cookie",
    ];
    let secret_key = |k: &str| {
        let k = k.to_ascii_lowercase();
        SECRET_KEYS.iter().any(|s| k.contains(s)) || k.ends_with("key") || k.ends_with("_key:")
    };
    let secret_shape = |w: &str| {
        let w = w.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_');
        w.len() >= 16
            && ["sk-", "ghp_", "gho_", "github_pat_", "xox", "AIza", "eyJ", "AKIA"]
                .iter()
                .any(|p| w.starts_with(p))
    };
    let mut out = Vec::new();
    let mut hide_next = false;
    for line in text.split('\n') {
        let mut words = Vec::new();
        for word in line.split(' ') {
            let lower = word.to_ascii_lowercase();
            let mut w = word.to_string();
            if hide_next && !word.is_empty() {
                w = "[redacted]".into();
                hide_next = false;
            } else if secret_shape(word) {
                w = "[redacted]".into();
            } else {
                if let Some(i) = w.find("://") {
                    let rest = &w[i + 3..];
                    let end = rest.find('/').unwrap_or(rest.len());
                    if let Some(at) = rest[..end].rfind('@') {
                        w = format!("{}://[redacted]@{}", &w[..i], &rest[at + 1..]);
                    }
                }
                // key=value pairs, also inside query strings.
                let parts: Vec<String> = w
                    .split_inclusive(['&', '?'])
                    .map(|part| {
                        let (body, sep) = match part.strip_suffix(['&', '?']) {
                            Some(b) => (b, &part[b.len()..]),
                            None => (part, ""),
                        };
                        match body.split_once('=') {
                            Some((k, v)) if !v.is_empty() && secret_key(k) => {
                                format!("{k}=[redacted]{sep}")
                            }
                            _ => part.to_string(),
                        }
                    })
                    .collect();
                w = parts.concat();
            }
            if lower == "bearer" || lower == "basic" || (lower.ends_with(':') && secret_key(&lower))
            {
                hide_next = true;
            }
            words.push(w);
        }
        hide_next = false;
        out.push(words.join(" "));
    }
    out.join("\n")
}

/// A selected folder is never execution trust: a project's own settings
/// (hooks, permission rules, auto-enabled MCP servers) never load in any
/// headless launch, including resumes, workflows, calls and scheduled jobs.
/// Read mode is fully isolated (no customizations at all, no tools); the other
/// modes keep the person's own user-level setup (skills, plugins, user MCP).
/// No retry with weaker flags if an older CLI refuses these options.
pub(crate) const CLAUDE_ISOLATION: &[&str] = &[
    "--safe-mode", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands",
];

/// Only the person's user-level settings; never the project's or local ones.
pub(crate) const CLAUDE_USER_ONLY: &[&str] = &["--setting-sources", "user"];

/// Launch flags for a headless Claude run in `read` (fully isolated) or any
/// other permission mode (user settings only).
pub(crate) fn claude_trust_flags(read: bool) -> &'static [&'static str] {
    if read { CLAUDE_ISOLATION } else { CLAUDE_USER_ONLY }
}

pub(crate) const CLAUDE_NO_TOOLS: &[&str] = &[
    "--restricted", "--tools", "", "--permission-mode", "dontAsk", "--permission-prompts", "none",
];

impl Config {
    fn command(&self, resume: Option<&str>, images: &[PathBuf]) -> Command {
        let mut cmd = Command::new(&self.program);
        cmd.current_dir(&self.cwd).envs(self.env.iter().map(|(k, v)| (k, v)));
        match self.agent {
            Agent::Claude => self.claude_args(&mut cmd, resume),
            Agent::Codex => self.codex_args(&mut cmd, resume, images),
        }
        if let Some(model) = &self.model {
            cmd.arg(format!("--model={model}"));
        }
        if self.agent == Agent::Codex {
            cmd.arg("-"); // Never put prompt text on the command line.
        }
        cmd
    }

    fn claude_args(&self, cmd: &mut Command, resume: Option<&str>) {
        cmd.args([
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--input-format",
            "stream-json",
            "--include-partial-messages",
        ]).args(claude_trust_flags(self.permission == Permission::Read));
        if self.permission != Permission::Read {
            cmd.args(["--permission-prompt-tool", "stdio"]);
        }
        match self.permission {
            Permission::Yolo => cmd.arg("--dangerously-skip-permissions"),
            Permission::Ask => cmd.args(["--permission-mode", "manual"]),
            Permission::Edit => cmd.args(["--permission-mode", "acceptEdits"]),
            Permission::Read => cmd.args(CLAUDE_NO_TOOLS),
        };
        if let Some(id) = resume.filter(|id| valid_session(id)) {
            cmd.arg(format!("--resume={id}"));
        }
        if let Some(effort) = &self.effort {
            cmd.arg(format!("--effort={effort}"));
        }
    }

    fn codex_args(&self, cmd: &mut Command, resume: Option<&str>, images: &[PathBuf]) {
        cmd.arg("exec");
        // --sandbox belongs to exec, before the resume subcommand.
        match self.permission {
            Permission::Yolo => cmd.arg("--dangerously-bypass-approvals-and-sandbox"),
            // exec has no approval channel: Ask must not be able to write.
            Permission::Ask | Permission::Read => cmd.args(["--sandbox", "read-only"]),
            // workspace-write: writable root is the process cwd (the worktree), no bypass flags.
            Permission::Edit => cmd.args(["--sandbox", "workspace-write"]),
        };
        if let Some(id) = resume.filter(|id| valid_session(id)) {
            cmd.args(["resume", id]);
        }
        for image in images {
            cmd.arg("--image").arg(image);
        }
        // End the variable-length image arguments before the stdin marker.
        cmd.arg("--json");
        if let Some(effort) = &self.effort {
            cmd.arg("-c")
                .arg(format!("model_reasoning_effort={}", json!(effort)));
        }
    }

    fn prompt(&self, mut text: String, attachments: Vec<Attachment>) -> Result<(String, Vec<tempfile::NamedTempFile>), String> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let mut files = Vec::new();
        let mut images = Vec::new();
        let mut blocks = Vec::new();
        for attachment in attachments {
            let (path, data) = match attachment {
                Attachment::Picked { path, image, .. } => (path, image),
                Attachment::Path(path) => {
                    let path = self.cwd.join(path);
                    if image_type(&path).is_none() {
                        files.push(path);
                        continue;
                    }
                    // Ordinary path arguments have no picker grant. The only other
                    // source is Desk's own capture in an isolated screen thread.
                    let root = if is_capture(&path) {
                        if self.permission != Permission::Read || self.agent != Agent::Claude {
                            return Err("Screen captures require a tool-free Claude chat".into());
                        }
                        crate::env::support_dir().join("live")
                    } else {
                        self.cwd.clone()
                    };
                    let rel = path.strip_prefix(&root).map_err(|_| "Select external images with the file picker")?;
                    let bytes = crate::project::read_regular(&root, rel, MAX_INLINE_IMAGE)?;
                    (path, Some(STANDARD.encode(bytes)))
                }
            };
            let Some((ext, media, format)) = image_type(&path) else {
                // Non-image attachments are references only, subject to CLI permissions.
                files.push(path);
                continue;
            };
            let data = data.ok_or("Missing image snapshot")?;
            if data.len() > (MAX_INLINE_IMAGE as usize).div_ceil(3) * 4 {
                return Err("Image is too large".into());
            }
            let bytes = STANDARD.decode(&data).map_err(|e| e.to_string())?;
            validate_image(&bytes, format)?;
            if self.agent == Agent::Claude {
                blocks.push(json!({"type":"image","source":{"type":"base64","media_type":media,"data":data}}));
            } else {
                // Codex opens its --image argument later. Pass a private snapshot,
                // never the original, mutable pathname.
                let mut file = tempfile::Builder::new().suffix(ext).tempfile().map_err(|e| e.to_string())?;
                file.write_all(&bytes).map_err(|e| e.to_string())?;
                images.push(file);
            }
        }
        if !files.is_empty() {
            text.push_str(&format!("\n\nAttached file paths: {}", json!(files)));
        }
        if self.agent == Agent::Claude {
            let content = if blocks.is_empty() {
                json!(text)
            } else {
                blocks.insert(0, json!({"type": "text", "text": text}));
                json!(blocks)
            };
            text = json!({
                "type": "user", "parent_tool_use_id": null,
                "message": {"role": "user", "content": content}
            })
            .to_string();
        }
        Ok((text, images))
    }
}

const MAX_INLINE_IMAGE: u64 = 5 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
pub enum Attachment {
    Path(PathBuf),
    /// The main window keeps selected image bytes only in the pending
    /// composer. A send never reads a picker path again.
    Picked { path: PathBuf, external: bool, image: Option<String> },
}

fn image_type(path: &Path) -> Option<(&'static str, &'static str, image::ImageFormat)> {
    use image::ImageFormat::*;
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some((".png", "image/png", Png)),
        "jpg" | "jpeg" => Some((".jpg", "image/jpeg", Jpeg)),
        "webp" => Some((".webp", "image/webp", WebP)),
        "gif" => Some((".gif", "image/gif", Gif)),
        _ => None,
    }
}

fn validate_image(bytes: &[u8], format: image::ImageFormat) -> Result<(), String> {
    if bytes.len() as u64 > MAX_INLINE_IMAGE || image::guess_format(bytes).ok() != Some(format) {
        return Err("Invalid or oversized image".into());
    }
    let mut reader = image::ImageReader::with_format(std::io::Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().map(|_| ()).map_err(|e| format!("Invalid image: {e}"))
}

fn is_capture(path: &Path) -> bool {
    path.parent() == Some(&crate::env::support_dir().join("live"))
        && path.file_name().and_then(|s| s.to_str())
            .and_then(|s| s.strip_prefix("live-")?.strip_suffix(".png"))
            .is_some_and(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_digit()))
}

fn picked_attachment(cwd: &Path, path: PathBuf) -> Result<Attachment, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    // Resolve only the directory. An alias in the project must not silently
    // grant an external target, even if a parent has changed since selection.
    let parent = path.parent().ok_or("Invalid selection")?;
    let dir = parent.canonicalize().map_err(|e| e.to_string())?;
    let root = cwd.canonicalize().ok();
    let external = !root.as_ref().is_some_and(|root| dir.starts_with(root));
    if external && !cwd.as_os_str().is_empty() && path.starts_with(cwd) {
        return Err("Attachment points outside the project".into());
    }
    let name = path.file_name().ok_or("Invalid selection")?;
    let image = if image_type(&path).is_some() {
        let bytes = crate::project::read_regular(&dir, Path::new(name), MAX_INLINE_IMAGE)?;
        Some(STANDARD.encode(bytes))
    } else {
        None
    };
    Ok(Attachment::Picked { path: dir.join(name), external, image })
}

#[tauri::command(async)]
pub fn chat_pick_attachments(
    handle: AppHandle,
    lock: State<crate::lock::Lock>,
    cwd: PathBuf,
) -> Result<Vec<Attachment>, String> {
    use tauri_plugin_dialog::DialogExt;
    unlocked(&lock)?;
    let files = handle.dialog().file().blocking_pick_files().unwrap_or_default();
    unlocked(&lock)?;
    files.into_iter().map(|file| {
        let path = file.into_path().map_err(|e| e.to_string())?;
        picked_attachment(&cwd, path)
    }).collect()
}

type Shared = Arc<Mutex<Chat>>;

const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const WRITE_QUEUE_LIMIT: usize = 8;

struct WriteJob {
    bytes: Vec<u8>,
    close_after: bool,
    done: mpsc::SyncSender<Result<(), String>>,
}

#[derive(Default)]
struct WriterState {
    queue: VecDeque<WriteJob>,
    closed: bool,
    error: Option<String>,
}

fn close_writer_state(s: &mut WriterState, reason: &str) {
    if !s.closed {
        s.closed = true;
        s.error.get_or_insert_with(|| reason.to_string());
    }
    let err = s.error.clone().unwrap_or_else(|| reason.to_string());
    while let Some(pending) = s.queue.pop_front() {
        let _ = pending.done.send(Err(err.clone()));
    }
}

/// Bounded per-process stdin writer. Keeping writes off the caller thread
/// guarantees a stuck child (full pipe) times out instead of hanging forever,
/// and closing/interrupting never waits for the writer thread.
#[derive(Clone)]
struct Writer {
    state: Arc<(Mutex<WriterState>, Condvar)>,
}

impl Writer {
    fn spawn(mut stdin: ChildStdin) -> std::io::Result<Self> {
        let state = Arc::new((Mutex::new(WriterState::default()), Condvar::new()));
        let worker = state.clone();
        std::thread::Builder::new()
            .name("chat-stdin".into())
            .spawn(move || {
                let (lock, cv) = &*worker;
                loop {
                    let job = {
                        let mut s = lock.lock().unwrap();
                        while s.queue.is_empty() && !s.closed {
                            s = cv.wait(s).unwrap();
                        }
                        if s.closed {
                            return;
                        }
                        let job = s.queue.pop_front().unwrap();
                        cv.notify_all();
                        job
                    };
                    let result = stdin
                        .write_all(&job.bytes)
                        .and_then(|()| stdin.flush())
                        .map_err(|e| format!("write chat: {e}"));
                    let close_reason = match &result {
                        Ok(()) if job.close_after => Some("write chat: closed".to_string()),
                        Err(err) => Some(err.clone()),
                        Ok(()) => None,
                    };
                    let _ = job.done.send(result);
                    if let Some(reason) = close_reason {
                        let mut s = lock.lock().unwrap();
                        close_writer_state(&mut s, &reason);
                        cv.notify_all();
                        return;
                    }
                }
            })?;
        Ok(Self { state })
    }

    fn close(&self, reason: &str) {
        let (lock, cv) = &*self.state;
        let mut s = lock.lock().unwrap();
        close_writer_state(&mut s, reason);
        cv.notify_all();
    }

    fn write(&self, bytes: Vec<u8>, close_after: bool, timeout: Duration) -> Result<(), String> {
        let deadline = Instant::now() + timeout;
        let (done_tx, done_rx) = mpsc::sync_channel(1);
        let (lock, cv) = &*self.state;
        {
            let mut s = lock.lock().unwrap();
            loop {
                if s.closed {
                    return Err(s
                        .error
                        .clone()
                        .unwrap_or_else(|| "write chat: closed".into()));
                }
                if s.queue.len() < WRITE_QUEUE_LIMIT {
                    s.queue.push_back(WriteJob {
                        bytes,
                        close_after,
                        done: done_tx,
                    });
                    cv.notify_all();
                    break;
                }
                let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                    close_writer_state(&mut s, "write chat: timed out");
                    cv.notify_all();
                    return Err("write chat: timed out".into());
                };
                let (next, wait) = cv.wait_timeout(s, left).unwrap();
                s = next;
                if wait.timed_out() && !s.closed && s.queue.len() >= WRITE_QUEUE_LIMIT {
                    close_writer_state(&mut s, "write chat: timed out");
                    cv.notify_all();
                    return Err("write chat: timed out".into());
                }
            }
        }
        let Some(left) = deadline.checked_duration_since(Instant::now()) else {
            self.close("write chat: timed out");
            return Err("write chat: timed out".into());
        };
        match done_rx.recv_timeout(left) {
            Ok(res) => res,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.close("write chat: timed out");
                Err("write chat: timed out".into())
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                let reason = lock
                    .lock()
                    .unwrap()
                    .error
                    .clone()
                    .unwrap_or_else(|| "write chat: closed".into());
                Err(reason)
            }
        }
    }
}

struct Process {
    child: Child,
    input: Option<Writer>,
    _images: Vec<tempfile::NamedTempFile>,
}

impl Drop for Process {
    fn drop(&mut self) {
        if let Some(input) = self.input.take() {
            input.close("write chat: closed");
        }
        if let Ok(Some(_)) = self.child.try_wait() {
            return;
        }
        #[cfg(unix)]
        {
            // SAFETY: process_group(0) made this unreaped child its group leader.
            unsafe { libc::killpg(self.child.id() as i32, libc::SIGKILL) };
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("taskkill.exe")
                .args(["/T", "/F", "/PID", &self.child.id().to_string()])
                .creation_flags(0x0800_0000)
                .output();
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Chat {
    config: Config,
    emit: Box<dyn Fn(ChatEvent) + Send>,
    process: Option<Process>,
    generation: u64,
    turn: Option<Turn>,
    turn_id: Option<u64>,
    last_turn_id: u64,
    cancelled_turn: u64,
    session_id: Option<String>,
    closed: bool,
    /// Dropped with the chat, after its process.
    _isolated_dir: Option<tempfile::TempDir>,
}

impl Chat {
    fn spawn(&mut self, shared: &Shared, images: Vec<tempfile::NamedTempFile>) -> Result<(), String> {
        let paths: Vec<_> = images.iter().map(|file| file.path().to_owned()).collect();
        let cmd = self.config.command(self.session_id.as_deref(), &paths);
        self.launch(shared, cmd).map_err(|e| format!("start {:?}: {e}", self.config.agent))?;
        self.process.as_mut().unwrap()._images = images;
        Ok(())
    }

    fn launch(&mut self, shared: &Shared, mut cmd: Command) -> std::io::Result<()> {
        // CLI launchers (including npm shims) can have a child of their own.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        let input = child.stdin.take().unwrap();
        let output = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let mut process = Process {
            child,
            input: None,
            _images: vec![],
        };
        process.input = Some(Writer::spawn(input)?);
        let errors = Arc::new(Mutex::new(String::new()));
        let copy = errors.clone();
        std::thread::Builder::new()
            .name("chat-stderr".into())
            .spawn(move || drain_stderr(stderr, &copy))?;

        self.generation += 1;
        let generation = self.generation;
        let weak = Arc::downgrade(shared);
        std::thread::Builder::new()
            .name("chat-stdout".into())
            .spawn(move || read_output(weak, generation, output, &errors))?;
        self.process = Some(process);
        Ok(())
    }

    fn current(&self, generation: u64) -> bool {
        self.generation == generation && self.process.is_some()
    }

    fn receive(&mut self, line: &str) {
        let Some(turn) = self.turn.take() else { return };
        let (turn, mut events) = parse::line(self.config.agent, turn, line);
        for event in &mut events {
            match event {
                ChatEvent::Error { message } => *message = redact(message),
                ChatEvent::PermissionRequest { cwd, .. } => {
                    *cwd = Some(self.config.cwd.to_string_lossy().into_owned());
                }
                _ => {}
            }
        }
        if turn.done {
            self.session_id = turn.session_id;
            self.turn_id = None;
        } else {
            self.turn = Some(turn);
        }
        for event in events {
            (self.emit)(event);
        }
    }

    fn fail(&mut self, message: String) {
        if self.turn.is_some() {
            (self.emit)(ChatEvent::Error { message });
        }
        self.stop(false);
    }

    fn stop(&mut self, interrupted: bool) {
        self.process.take();
        self.turn_id = None;
        if let Some(turn) = self.turn.take() {
            self.session_id = turn.session_id;
            (self.emit)(ChatEvent::TurnEnd {
                session_id: self.session_id.clone(),
                interrupted,
            });
        }
    }

    fn interrupt_turn(&mut self, turn_id: u64) -> bool {
        if self.turn.is_some() && self.turn_id == Some(turn_id) {
            self.stop(true);
            true
        } else {
            if self.turn.is_none() && self.last_turn_id < turn_id {
                self.cancelled_turn = self.cancelled_turn.max(turn_id);
            }
            false
        }
    }

    fn send(shared: &Shared, text: String, attachments: Vec<Attachment>) -> Result<(), String> {
        Self::send_for_turn(shared, text, attachments, None)
    }

    fn send_for_turn(
        shared: &Shared,
        text: String,
        attachments: Vec<Attachment>,
        turn_id: Option<u64>,
    ) -> Result<(), String> {
        let (input, generation, prompt, codex) = {
            let mut chat = shared.lock().unwrap();
            if chat.closed {
                return Err("Chat closed".into());
            }
            if chat.turn.is_some() {
                return Err("A turn is already running".into());
            }
            if let Some(id) = turn_id
                && id <= chat.cancelled_turn
            {
                return Err("Turn expired before sending".into());
            }
            let (prompt, images) = chat.config.prompt(text, attachments)?;
            let codex = chat.config.agent == Agent::Codex;
            if chat
                .process
                .as_mut()
                .is_some_and(|p| p.input.is_none() || !matches!(p.child.try_wait(), Ok(None)))
            {
                chat.process.take();
            }
            (chat.emit)(ChatEvent::TurnStart);
            chat.turn = Some(Turn::new(chat.session_id.clone()));
            chat.turn_id = turn_id;
            if let Some(id) = turn_id {
                chat.last_turn_id = chat.last_turn_id.max(id);
            }
            if chat.process.is_none()
                && let Err(e) = chat.spawn(shared, images)
            {
                chat.fail(e.clone());
                return Err(e);
            }
            let process = chat.process.as_mut().unwrap();
            let input = if codex {
                process.input.take()
            } else {
                process.input.clone()
            };
            (input.unwrap(), chat.generation, prompt, codex)
        };
        write_line(shared, input, generation, prompt, codex)
    }

    fn answer(shared: &Shared, id: &str, allow: bool, always: bool) -> Result<(), String> {
        let (input, generation, response) = {
            let mut chat = shared.lock().unwrap();
            // exec consumes stdin to EOF. It has no interactive reply channel.
            if chat.config.agent == Agent::Codex {
                return Err("codex exec cannot receive interactive permission replies".into());
            }
            if allow && chat.config.permission == Permission::Read {
                return Err("Tools are disabled in Read mode".into());
            }
            let request = chat
                .turn
                .as_mut()
                .and_then(|turn| turn.pending.remove(id))
                .ok_or("Unknown or expired permission request")?;
            let input = chat
                .process
                .as_ref()
                .and_then(|p| p.input.clone())
                .ok_or("Chat closed")?;
            (input, chat.generation, request.response(id, allow, always))
        };
        write_line(shared, input, generation, response, false)
    }
}

/// Ignore trailing output from a process replaced after an interrupt or resume.
fn read_output(
    weak: Weak<Mutex<Chat>>,
    generation: u64,
    output: impl Read,
    errors: &Mutex<String>,
) {
    let mut lines = BufReader::new(output).lines();
    loop {
        let line = lines.next();
        let Some(shared) = weak.upgrade() else { return };
        let mut chat = shared.lock().unwrap();
        if !chat.current(generation) {
            return;
        }
        match line {
            Some(Ok(line)) => chat.receive(&line),
            Some(Err(e)) => {
                chat.fail(format!("read chat: {e}"));
                return;
            }
            None => {
                let detail = redact(errors.lock().unwrap().trim());
                chat.fail(format!("Agent exited before completing the turn. {detail}"));
                return;
            }
        }
    }
}

/// A full input pipe must never hold the chat lock or block the caller forever.
fn write_line(
    shared: &Shared,
    input: Writer,
    generation: u64,
    mut line: String,
    close_after: bool,
) -> Result<(), String> {
    line.push('\n');
    let result = input.write(line.into_bytes(), close_after, WRITE_TIMEOUT);
    if let Err(error) = result {
        let mut chat = shared.lock().unwrap();
        if chat.current(generation) {
            chat.fail(error.clone());
        }
        return Err(error);
    }
    Ok(())
}

/// Drain concurrently even on successful runs. Retain only the tail for startup errors.
fn drain_stderr(mut stderr: impl Read, tail: &Mutex<String>) {
    let mut buf = [0; 1024];
    while let Ok(n @ 1..) = stderr.read(&mut buf) {
        let mut text = tail.lock().unwrap();
        text.push_str(&String::from_utf8_lossy(&buf[..n]));
        let start = text.ceil_char_boundary(text.len().saturating_sub(1024));
        text.drain(..start);
    }
}

#[derive(Default)]
pub struct Chats(Mutex<HashMap<String, Shared>>);

impl Chats {
    fn start(
        &self,
        id: String,
        config: Config,
        resume: Option<String>,
        emit: impl Fn(ChatEvent) + Send + 'static,
    ) -> Result<(), String> {
        let mut config = config;
        config.validate()?;
        // Empty cwd is the explicit unscoped Read request. Never pass it on to
        // Command, where an omitted working directory would inherit Desk's.
        let isolated_dir = if config.cwd.as_os_str().is_empty() {
            if config.permission != Permission::Read || config.agent != Agent::Claude {
                return Err("A tool-free chat requires Claude in Read mode. Choose a project for other modes.".into());
            }
            let dir = tempfile::Builder::new().prefix("desk-read-").tempdir().map_err(|e| e.to_string())?;
            config.cwd = dir.path().to_path_buf();
            Some(dir)
        } else {
            None
        };
        let resume = resume.filter(|_| isolated_dir.is_none());
        if let Some(id) = &resume
            && !valid_session(id)
        {
            return Err("Invalid session id".into());
        }
        let mut chats = self.0.lock().unwrap();
        if chats.contains_key(&id) {
            return Err("Chat already open".into());
        }
        chats.insert(
            id,
            Arc::new(Mutex::new(Chat {
                config,
                emit: Box::new(emit),
                process: None,
                generation: 0,
                turn: None,
                turn_id: None,
                last_turn_id: 0,
                cancelled_turn: 0,
                session_id: resume,
                closed: false,
                _isolated_dir: isolated_dir,
            })),
        );
        Ok(())
    }

    /// Start a chat for another module (workflow nodes) with its own event sink.
    pub(crate) fn open(
        &self,
        id: String,
        config: Config,
        emit: impl Fn(ChatEvent) + Send + 'static,
    ) -> Result<(), String> {
        self.start(id, config, None, emit)
    }

    pub(crate) fn send_text(&self, id: &str, text: String) -> Result<(), String> {
        Chat::send(&self.get(id)?, text, vec![])
    }

    pub(crate) fn send_text_for_turn(
        &self,
        id: &str,
        turn_id: u64,
        text: String,
    ) -> Result<(), String> {
        Chat::send_for_turn(&self.get(id)?, text, vec![], Some(turn_id))
    }

    pub(crate) fn answer(&self, id: &str, request: &str, allow: bool) -> Result<(), String> {
        Chat::answer(&self.get(id)?, request, allow, false)
    }

    pub(crate) fn interrupt(&self, id: &str) -> Result<(), String> {
        let shared = self.get(id)?;
        let mut chat = shared.lock().unwrap();
        if chat.turn.is_some() {
            chat.stop(true);
        }
        Ok(())
    }

    /// Compare-and-interrupt under the chat lock: stops the turn only if
    /// `turn_id` is still the active one. Returns `true` if a turn was stopped.
    /// If no turn is running yet and `turn_id` has not started, records it as
    /// expired so a delayed `send_text_for_turn` with that id is rejected.
    pub(crate) fn interrupt_turn(&self, id: &str, turn_id: u64) -> Result<bool, String> {
        let shared = self.get(id)?;
        let mut chat = shared.lock().unwrap();
        Ok(chat.interrupt_turn(turn_id))
    }

    #[cfg(test)]
    pub(crate) fn start_fake_turn(&self, id: &str, turn_id: u64) -> Result<(), String> {
        let shared = self.get(id)?;
        let mut chat = shared.lock().unwrap();
        if chat.turn.is_some() {
            return Err("A turn is already running".into());
        }
        if turn_id <= chat.cancelled_turn {
            return Err("Turn expired before sending".into());
        }
        (chat.emit)(ChatEvent::TurnStart);
        chat.turn = Some(Turn::new(chat.session_id.clone()));
        chat.turn_id = Some(turn_id);
        chat.last_turn_id = chat.last_turn_id.max(turn_id);
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn finish_fake_turn(&self, id: &str, interrupted: bool) {
        if let Ok(shared) = self.get(id) {
            let mut chat = shared.lock().unwrap();
            if let Some(turn) = chat.turn.take() {
                chat.turn_id = None;
                chat.session_id = turn.session_id;
                (chat.emit)(ChatEvent::TurnEnd {
                    session_id: chat.session_id.clone(),
                    interrupted,
                });
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn has_running_turn(&self, id: &str) -> bool {
        self.get(id)
            .ok()
            .is_some_and(|s| s.lock().unwrap().turn.is_some())
    }

    fn get(&self, id: &str) -> Result<Shared, String> {
        self.0
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| "No such chat".into())
    }

    #[cfg(test)]
    pub(crate) fn count(&self) -> usize {
        self.0.lock().unwrap().len()
    }

    /// Session id the agent reported for the chat (None: not yet).
    pub(crate) fn session_id(&self, id: &str) -> Option<String> {
        self.get(id).ok()?.lock().unwrap().session_id.clone()
    }

    pub(crate) fn close(&self, id: &str) {
        // Take the chat out of the map first: a reader thread holding the chat's
        // lock may be waiting for the map (opening another chat), so the map's
        // lock must never be held while waiting for a chat's.
        let removed = self.0.lock().unwrap().remove(id);
        if let Some(shared) = removed {
            let mut chat = shared.lock().unwrap();
            chat.closed = true;
            chat.stop(true);
        }
    }

    pub fn shutdown(&self) {
        let all: Vec<Shared> = self.0.lock().unwrap().drain().map(|(_, c)| c).collect();
        for shared in all {
            let mut chat = shared.lock().unwrap();
            chat.closed = true;
            chat.stop(true);
        }
    }
}

fn unlocked(lock: &crate::lock::Lock) -> Result<(), String> {
    if lock.is_locked() {
        return Err(tr!("desk jest zablokowany", "desk is locked").into());
    }
    Ok(())
}

fn open_chat<R: tauri::Runtime>(
    handle: &AppHandle<R>,
    chat_id: String,
    config: Config,
    resume: Option<String>,
) -> Result<(), String> {
    let app = handle.clone();
    handle
        .state::<Chats>()
        .start(chat_id.clone(), config, resume, move |event| {
            let payload = Payload {
                chat_id: &chat_id,
                event,
            };
            let _ = app.emit_to("main", "chat://event", payload);
        })
}

#[tauri::command(async)]
pub fn chat_start(
    handle: AppHandle,
    chat_id: String,
    agent: Agent,
    cwd: PathBuf,
    model: Option<String>,
    effort: Option<String>,
    permission: Permission,
    resume: Option<String>,
) -> Result<(), String> {
    unlocked(&handle.state::<crate::lock::Lock>())?;
    if chat_id.trim().is_empty() {
        return Err("Empty chat id".into());
    }
    let home = crate::env::home();
    let cwd = if permission == Permission::Read
        && (cwd.as_os_str().is_empty()
            || cwd == home
            || home
                .canonicalize()
                .ok()
                .is_some_and(|h| cwd.canonicalize().ok().as_ref() == Some(&h)))
    {
        PathBuf::new()
    } else {
        if !cwd.is_dir() {
            return Err(format!("Folder does not exist: {}", cwd.display()));
        }
        cwd.canonicalize().map_err(|e| e.to_string())?
    };
    let program = match agent {
        Agent::Claude => crate::env::claude_bin(),
        Agent::Codex => "codex",
    };
    // which searches PATHEXT too, including the .cmd shims installed by npm.
    let program = crate::agents::which(program).ok_or_else(|| format!("{program} not found"))?;
    let config = Config {
        agent,
        program,
        cwd,
        model,
        effort,
        permission,
        env: Vec::new(),
    };
    open_chat(&handle, chat_id, config, resume)
}

#[tauri::command(async)]
pub fn chat_send(
    chats: State<Chats>,
    lock: State<crate::lock::Lock>,
    chat_id: String,
    text: String,
    attachments: Vec<Attachment>,
) -> Result<(), String> {
    unlocked(&lock)?;
    Chat::send(&chats.get(&chat_id)?, text, attachments)
}

#[tauri::command(async)]
pub fn chat_interrupt(chats: State<Chats>, chat_id: String) -> Result<(), String> {
    chats.interrupt(&chat_id)
}

#[tauri::command(async)]
pub fn chat_answer_permission(
    chats: State<Chats>,
    lock: State<crate::lock::Lock>,
    chat_id: String,
    request_id: String,
    allow: bool,
    always: bool,
) -> Result<(), String> {
    unlocked(&lock)?;
    Chat::answer(&chats.get(&chat_id)?, &request_id, allow, always)
}

#[tauri::command(async)]
pub fn chat_close(chats: State<Chats>, chat_id: String) {
    chats.close(&chat_id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use ChatEvent::*;
    use serde_json::Value;
    use std::fs;
    use std::sync::mpsc::{self, Receiver};
    use std::time::Duration;

    fn config(agent: Agent, permission: Permission) -> Config {
        Config {
            agent,
            permission,
            program: PathBuf::from("nonexistent-desk-chat-test-cli"),
            cwd: std::env::current_dir().unwrap(),
            model: Some("example".into()),
            effort: Some("high".into()),
            env: Vec::new(),
        }
    }

    fn args(cfg: &Config, resume: Option<&str>, images: &[PathBuf]) -> Vec<String> {
        cfg.command(resume, images)
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn review_approval_preserves_full_input() {
        let hidden = "MARKER_AFTER_500";
        let input = json!({"file_path":"report.txt","content":format!("{}{}", "A".repeat(520),hidden)});
        let req = json!({"type":"control_request","request_id":"r","request":{"subtype":"can_use_tool","tool_name":"Write","input":input}});
        let (mut t, events) = parse::line(Agent::Claude, Turn::new(None), &req.to_string());
        let ChatEvent::PermissionRequest { summary, .. } = &events[0] else {
            panic!()
        };
        let approved = t.pending.remove("r").unwrap().response("r", true, false);
        assert!(approved.contains(hidden));
        assert!(
            summary.contains(hidden),
            "visible: {} characters, allowed full input",
            summary.chars().count()
        );
    }
    #[test]
    fn review_cancellation_reaches_webview() {
        let req = json!({"type":"control_request","request_id":"a","request":{"subtype":"can_use_tool","tool_name":"Read","input":{}}});
        let (t, _) = parse::line(Agent::Claude, Turn::new(None), &req.to_string());
        let (t, events) = parse::line(
            Agent::Claude,
            t,
            r#"{"type":"control_cancel_request","request_id":"a"}"#,
        );
        assert!(!t.pending.contains_key("a"));
        assert!(
            matches!(&events[..], [PermissionCancelled { id }] if id == "a"),
            "webview is never told to drop expired prompt A"
        );
    }
    #[test]
    fn review_plan_mode_uses_restricted_launch() {
        let cfg = Config {
            agent: Agent::Claude,
            program: "placeholder".into(),
            cwd: ".".into(),
            model: None,
            effort: None,
            permission: Permission::Read,
            env: vec![],
        };
        let cmd = cfg.command(None, &[]);
        let flags: Vec<_> = cmd.get_args().map(|s| s.to_str().unwrap()).collect();
        assert!(
            flags.contains(&"--bare")
                || flags.contains(&"--restricted")
                || flags.contains(&"--setting-sources"),
            "ordinary discovery flags: {flags:?}"
        );
    }

    #[test]
    #[cfg(unix)]
    fn review_inline_attachment_checks_target() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("under-review");
        fs::create_dir(&project).unwrap();
        let unrelated = dir.path().join("different.txt");
        fs::write(&unrelated, b"example only").unwrap();
        std::os::unix::fs::symlink(&unrelated, project.join("diagram.png")).unwrap();
        let cfg = Config {
            agent: Agent::Claude,
            program: "placeholder".into(),
            cwd: project,
            model: None,
            effort: None,
            permission: Permission::Read,
            env: vec![],
        };
        let Ok((msg, _)) = cfg.prompt("look".into(), vec![Attachment::Path("diagram.png".into())]) else {
            return; // refused before a prompt was built
        };
        let v: Value = serde_json::from_str(&msg).unwrap();
        assert!(
            v["message"]["content"][1]["source"]["data"].is_null(),
            "non-image from outside folder in inline block: {msg}"
        );
    }

    #[test]
    fn review_read_has_no_tools() {
        let argv = args(&config(Agent::Claude, Permission::Read), None, &[]);
        assert!(argv.windows(2).any(|p| p == ["--tools", ""]), "{argv:?}");
    }

    #[test]
    fn unscoped_calls_have_a_private_empty_directory_and_no_tools() {
        let chats = Chats::default();
        let mut cfg = config(Agent::Claude, Permission::Read);
        cfg.cwd = PathBuf::new();
        chats.start("call".into(), cfg, Some("prior-project".into()), |_| {}).unwrap();
        let path = {
            let chat = chats.get("call").unwrap();
            let chat = chat.lock().unwrap();
            assert!(chat.session_id.is_none());
            let cmd = chat.config.command(None, &[]);
            assert!(args(&chat.config, None, &[]).windows(2).any(|p| p == ["--tools", ""]));
            cmd.get_current_dir().unwrap().to_owned()
        };
        assert_ne!(path, crate::env::home());
        assert_eq!(path.read_dir().unwrap().count(), 0);
        chats.close("call");
        assert!(!path.exists());
        let mut unsupported = config(Agent::Codex, Permission::Read);
        unsupported.cwd = PathBuf::new();
        assert!(chats.open("screen".into(), unsupported, |_| {}).is_err());
    }

    #[test]
    fn close_does_not_hold_the_map_while_waiting_for_a_busy_chat() {
        // A reader thread holds a chat's lock while an event handler opens another
        // chat (needs the map). close() must not hold the map while it waits.
        let chats = Arc::new(Chats::default());
        chats.open("a".into(), config(Agent::Claude, Permission::Yolo), |_| {}).unwrap();
        let busy = chats.get("a").unwrap();
        let (locked_tx, locked_rx) = mpsc::channel();
        let opener = {
            let (chats, busy) = (chats.clone(), busy.clone());
            std::thread::spawn(move || {
                let _held = busy.lock().unwrap();
                locked_tx.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(300));
                chats.open("b".into(), config(Agent::Claude, Permission::Yolo), |_| {}).unwrap();
            })
        };
        locked_rx.recv().unwrap();
        let (done_tx, done_rx) = mpsc::channel();
        let closer = {
            let chats = chats.clone();
            std::thread::spawn(move || {
                chats.close("a");
                done_tx.send(()).unwrap();
            })
        };
        assert!(
            done_rx.recv_timeout(Duration::from_secs(5)).is_ok(),
            "close deadlocked against a chat that opens another chat"
        );
        opener.join().unwrap();
        closer.join().unwrap();
        assert!(chats.get("a").is_err() && chats.get("b").is_ok());
    }

    #[test]
    fn permission_modes_and_resume_are_passed_as_separate_arguments() {
        for (mode, claude, codex) in [
            (
                Permission::Ask,
                vec!["--permission-mode", "manual"],
                vec!["--sandbox", "read-only"],
            ),
            (
                Permission::Edit,
                vec!["--permission-mode", "acceptEdits"],
                vec!["--sandbox", "workspace-write"],
            ),
            (
                Permission::Read,
                CLAUDE_NO_TOOLS.to_vec(),
                vec!["--sandbox", "read-only"],
            ),
            (
                Permission::Yolo,
                vec!["--dangerously-skip-permissions"],
                vec!["--dangerously-bypass-approvals-and-sandbox"],
            ),
        ] {
            let c = config(Agent::Claude, mode);
            let mut expected = vec![
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--input-format",
                "stream-json",
                "--include-partial-messages",
            ];
            expected.extend(claude_trust_flags(mode == Permission::Read));
            if mode != Permission::Read {
                expected.extend(["--permission-prompt-tool", "stdio"]);
            }
            expected.extend(claude);
            expected.extend(["--resume=session", "--effort=high", "--model=example"]);
            assert_eq!(args(&c, Some("session"), &[]), expected);
            let c = config(Agent::Codex, mode);
            let mut expected = vec!["exec"];
            expected.extend(codex);
            expected.extend([
                "resume",
                "thread",
                "--json",
                "-c",
                r#"model_reasoning_effort="high""#,
                "--model=example",
                "-",
            ]);
            assert_eq!(args(&c, Some("thread"), &[]), expected);
        }
        let mut c = config(Agent::Codex, Permission::Read);
        c.effort = None;
        c.model = None;
        assert_eq!(
            args(&c, None, &[]),
            ["exec", "--sandbox", "read-only", "--json", "-"]
        );
    }

    #[test]
    fn option_like_values_are_rejected_and_bound_to_their_flag() {
        for model in ["-draft", "--help", "a b", "x\ny", "", "-c", "m;rm"] {
            let mut c = config(Agent::Codex, Permission::Read);
            c.model = Some(model.into());
            assert!(c.validate().is_err(), "{model:?}");
        }
        for effort in ["--sandbox", "-x", "ultra", ""] {
            let mut c = config(Agent::Claude, Permission::Read);
            c.effort = Some(effort.into());
            assert!(c.validate().is_err(), "{effort:?}");
        }
        for model in ["opus", "claude-opus-5-5[1m]", "gpt-6.3-astra", "org/model:1"] {
            let mut c = config(Agent::Claude, Permission::Read);
            c.model = Some(model.into());
            assert!(c.validate().is_ok(), "{model:?}");
        }
        // A resumed id that looks like a flag is dropped, never passed.
        let c = config(Agent::Codex, Permission::Read);
        let argv = args(&c, Some("--dangerously-bypass-approvals-and-sandbox"), &[]);
        assert!(!argv.iter().any(|a| a.contains("dangerously")));
        let chats = Chats::default();
        assert!(chats
            .start("x".into(), c, Some("--oops".into()), |_| {})
            .is_err());
    }

    #[test]
    fn stderr_is_redacted_before_it_reaches_the_webview() {
        let raw = "failed https://user:hunter2@example.com/repo?token=abc123&x=1 \
                   Authorization: Bearer sk-live-0123456789abcdef OPENAI_API_KEY=sk-proj-aaaaaaaaaaaaaaaaaaaa \
                   ghp_0123456789abcdefghij normal text";
        let out = redact(raw);
        for secret in ["hunter2", "abc123", "sk-live", "sk-proj", "ghp_0123"] {
            assert!(!out.contains(secret), "{secret} leaked: {out}");
        }
        assert!(out.contains("example.com") && out.contains("normal text"));
    }

    fn image_fixture(dir: &Path) -> PathBuf {
        let path = dir.join("a b.PNG");
        image::DynamicImage::new_rgb8(2, 1).save(&path).unwrap();
        path
    }

    #[test]
    fn selected_image_survives_replacement_and_external_files_are_identified() {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let path = image_fixture(other.path());
        let bytes = fs::read(&path).unwrap();
        let picked = picked_attachment(dir.path(), path.clone()).unwrap();
        assert!(matches!(picked, Attachment::Picked { external: true, .. }));
        let mut claude = config(Agent::Claude, Permission::Read);
        claude.cwd = dir.path().to_owned();
        assert!(claude.prompt("x".into(), vec![Attachment::Path(path.clone())]).is_err());
        fs::write(&path, "replaced").unwrap();
        let (body, images) = claude.prompt("look".into(), vec![picked]).unwrap();
        assert!(images.is_empty());
        let user: Value = serde_json::from_str(&body).unwrap();
        let content = user["message"]["content"].as_array().unwrap();
        assert_eq!(content[0]["type"], "text");
        assert_eq!(content[1]["type"], "image");
        assert_eq!(content[1]["source"]["media_type"], "image/png");
        assert_eq!(content[1]["source"]["data"], STANDARD.encode(bytes));
        let bad = picked_attachment(dir.path(), path).unwrap();
        assert!(claude.prompt("x".into(), vec![bad]).is_err());
    }

    #[test]
    fn prompts_stay_on_stdin_and_attachment_paths_stay_intact() {
        let dir = tempfile::tempdir().unwrap();
        let path = image_fixture(dir.path());
        let prompt = "--help\n\"$()\"";
        let paths = || vec![Attachment::Path("a b.PNG".into()), Attachment::Path("notes & files.txt".into())];
        let mut claude = config(Agent::Claude, Permission::Ask);
        claude.cwd = dir.path().to_owned();
        let (body, images) = claude.prompt(prompt.into(), paths()).unwrap();
        assert!(images.is_empty());
        assert_eq!(body.lines().count(), 1);
        let user: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(user["type"], "user");
        assert_eq!(user["message"]["role"], "user");
        let text = user["message"]["content"][0]["text"].as_str().unwrap();
        assert!(text.starts_with(prompt) && text.contains("notes & files.txt"));
        let mut codex = config(Agent::Codex, Permission::Read);
        codex.cwd = dir.path().to_owned();
        let (text, images) = codex.prompt(prompt.into(), paths()).unwrap();
        assert!(text.contains("notes & files.txt") && !text.contains("a b.PNG"));
        assert_ne!(images[0].path(), path);
        assert_eq!(fs::read(images[0].path()).unwrap(), fs::read(path).unwrap());
        let argv = args(&codex, Some("thread"), &[images[0].path().to_owned()]);
        assert!(!argv.iter().any(|a| a.contains(prompt)));
        assert!(argv.windows(2).any(|p| p[0] == "--image" && Path::new(&p[1]) == images[0].path()));
    }

    fn start(chats: &Chats, id: &str, agent: Agent) -> (Shared, Receiver<ChatEvent>) {
        let (tx, rx) = mpsc::channel();
        chats
            .start(id.into(), config(agent, Permission::Ask), None, move |event| {
                let _ = tx.send(event);
            })
            .unwrap();
        (chats.get(id).unwrap(), rx)
    }

    fn next(rx: &Receiver<ChatEvent>) -> ChatEvent {
        rx.recv_timeout(Duration::from_secs(10)).unwrap()
    }

    #[test]
    fn tauri_delivers_a_failed_start_to_the_main_window_only() {
        use tauri::{Listener, WebviewUrl, WebviewWindowBuilder};
        let app = tauri::test::mock_builder()
            .manage(Chats::default())
            .manage(crate::lock::Lock::default())
            .build(crate::context())
            .unwrap();
        let (tx, rx) = mpsc::channel();
        for label in ["main", "preview"] {
            let window = WebviewWindowBuilder::new(&app, label, WebviewUrl::default())
                .build()
                .unwrap();
            let tx = tx.clone();
            window.listen("chat://event", move |event| {
                let payload: Value = serde_json::from_str(event.payload()).unwrap();
                tx.send((label, payload)).unwrap();
            });
        }
        let mut cfg = config(Agent::Claude, Permission::Read);
        let dir = tempfile::tempdir().unwrap();
        cfg.program = dir.path().join("missing");
        open_chat(app.handle(), "chat1".into(), cfg, None).unwrap();
        assert!(
            chat_send(
                app.state(),
                app.state(),
                "chat1".into(),
                "test".into(),
                vec![]
            )
            .is_err()
        );
        for kind in ["turn_start", "error", "turn_end"] {
            let (label, payload) = rx.recv_timeout(Duration::from_secs(2)).unwrap();
            assert_eq!(label, "main");
            assert_eq!(payload["chatId"], "chat1");
            assert_eq!(payload["type"], kind);
        }
        assert!(rx.try_recv().is_err());
        chat_close(app.state(), "chat1".into());
    }

    /// The test binary doubles as the agent, so even the pipe and process
    /// lifecycle tests work without installed CLIs, a shell, or credentials.
    fn launch_fixture(chat: &Shared, kind: &str) {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args(["--exact", "chat::tests::pipe_round_trip", "--nocapture"])
            .env("DESK_TEST_CHAT_PIPE", kind);
        chat.lock().unwrap().launch(chat, cmd).unwrap();
    }

    fn fixture(kind: &str) {
        println!(); // Separate the test harness banner from the first JSON line.
        if kind == "codex" {
            let mut prompt = String::new();
            std::io::stdin().read_to_string(&mut prompt).unwrap();
            assert_eq!(prompt, "only codex\n");
            println!("{}", include_str!("../tests/fixtures/chat/codex.jsonl"));
            return;
        }
        let mut lines = std::io::stdin().lock().lines();
        while let Some(Ok(line)) = lines.next() {
            let user: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(user["type"], "user");
            if kind == "eof" {
                return;
            }
            println!(
                "{}",
                json!({"type":"system","subtype":"init","session_id":"abc"})
            );
            println!(
                "{}",
                json!({"type":"control_request","request_id":"r1","request":{
                    "subtype":"can_use_tool","tool_name":"Read","input":{"file_path":"file.txt"}
                }})
            );
            let Some(Ok(answer)) = lines.next() else {
                return;
            };
            let answer: Value = serde_json::from_str(&answer).unwrap();
            let behavior = &answer["response"]["response"]["behavior"];
            println!(
                "{}",
                json!({"type":"result","subtype":"success","result":behavior})
            );
        }
    }

    #[test]
    fn pipe_round_trip() {
        if let Ok(kind) = std::env::var("DESK_TEST_CHAT_PIPE") {
            return fixture(&kind);
        }
        let chats = Chats::default();
        let (claude, a) = start(&chats, "a", Agent::Claude);
        let (codex, b) = start(&chats, "b", Agent::Codex);
        assert!(
            chats
                .start("a".into(), config(Agent::Codex, Permission::Yolo), None, |_| {})
                .is_err()
        );
        launch_fixture(&claude, "claude");
        launch_fixture(&codex, "codex");
        Chat::send(&codex, "only codex".into(), vec![]).unwrap();
        for allow in [true, false] {
            Chat::send(&claude, "hello".into(), vec![]).unwrap();
            assert_eq!(next(&a), TurnStart);
            assert!(matches!(next(&a), PermissionRequest { id, .. } if id == "r1"));
            assert!(Chat::send(&claude, "overlap".into(), vec![]).is_err());
            assert!(Chat::answer(&claude, "wrong", true, false).is_err());
            Chat::answer(&claude, "r1", allow, false).unwrap();
            assert_eq!(
                next(&a),
                TextDelta {
                    text: if allow { "allow" } else { "deny" }.into()
                }
            );
            assert_eq!(
                next(&a),
                TurnEnd {
                    session_id: Some("abc".into()),
                    interrupted: false
                }
            );
            assert!(Chat::answer(&claude, "r1", true, false).is_err());
        }
        assert_eq!(claude.lock().unwrap().generation, 1);
        assert_eq!(next(&b), TurnStart);
        loop {
            let event = next(&b);
            if let TurnEnd {
                session_id,
                interrupted,
            } = event
            {
                assert!(!interrupted);
                assert_eq!(
                    session_id.as_deref(),
                    Some("0197a3d8-d0e2-7107-831b-a43876e3ef18")
                );
                break;
            }
            assert!(!matches!(event, PermissionRequest { .. } | Error { .. }));
        }
        Chat::send(&claude, "interrupt".into(), vec![]).unwrap();
        assert_eq!(next(&a), TurnStart);
        assert!(matches!(next(&a), PermissionRequest { .. }));
        claude.lock().unwrap().stop(true);
        assert_eq!(
            next(&a),
            TurnEnd {
                session_id: Some("abc".into()),
                interrupted: true
            }
        );
        assert!(Chat::answer(&claude, "r1", true, false).is_err());
        assert_eq!(claude.lock().unwrap().session_id.as_deref(), Some("abc"));
        chats.close("a");
        assert!(Chat::send(&claude, "stale".into(), vec![]).is_err());
        assert!(chats.get("a").is_err());
        assert!(chats.get("b").is_ok());

        let (other, rx) = start(&chats, "a", Agent::Claude);
        launch_fixture(&other, "eof");
        Chat::send(&other, "unexpected EOF".into(), vec![]).unwrap();
        assert_eq!(next(&rx), TurnStart);
        assert!(matches!(next(&rx), Error { .. }));
        assert_eq!(
            next(&rx),
            TurnEnd {
                session_id: None,
                interrupted: false
            }
        );
        chats.shutdown();
        assert!(chats.get("b").is_err());
    }

    fn launch_stalling_child(chat: &Shared, test_name: &str) {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args(["--exact", test_name, "--nocapture"])
            .env("DESK_TEST_CHAT_STALL", "1");
        chat.lock().unwrap().launch(chat, cmd).unwrap();
    }

    #[test]
    fn blocked_stdin_write_times_out_and_ends_turn() {
        if std::env::var_os("DESK_TEST_CHAT_STALL").is_some() {
            std::thread::sleep(Duration::from_secs(60));
            return;
        }
        let chats = Arc::new(Chats::default());
        let (shared, rx) = start(&chats, "stall", Agent::Claude);
        launch_stalling_child(
            &shared,
            "chat::tests::blocked_stdin_write_times_out_and_ends_turn",
        );
        let payload = "x".repeat(4 * 1024 * 1024);
        let (done_tx, done_rx) = mpsc::channel();
        let sender = {
            let shared = shared.clone();
            std::thread::spawn(move || {
                let res = Chat::send(&shared, payload, vec![]);
                let _ = done_tx.send(res);
            })
        };
        // Longer than WRITE_TIMEOUT (10s).
        let result = match done_rx.recv_timeout(Duration::from_secs(15)) {
            Ok(res) => res,
            Err(_) => {
                chats.close("stall");
                let _ = sender.join();
                panic!("Chat::send hung on a full stdin pipe");
            }
        };
        sender.join().unwrap();
        let err = result.expect_err("stuck write must fail");
        assert!(err.contains("timed out"), "unexpected error: {err}");
        assert_eq!(next(&rx), TurnStart);
        assert!(matches!(next(&rx), Error { message } if message.contains("timed out")));
        assert_eq!(
            next(&rx),
            TurnEnd {
                session_id: None,
                interrupted: false
            }
        );
        {
            let chat = shared.lock().unwrap();
            assert!(chat.process.is_none());
            assert!(chat.turn.is_none());
        }
        chats.close("stall");
    }

    #[test]
    fn interrupt_and_close_work_while_stdin_write_is_blocked() {
        if std::env::var_os("DESK_TEST_CHAT_STALL").is_some() {
            std::thread::sleep(Duration::from_secs(60));
            return;
        }
        let chats = Arc::new(Chats::default());
        for (id, do_close) in [("stall-i", false), ("stall-c", true)] {
            let (shared, rx) = start(&chats, id, Agent::Claude);
            launch_stalling_child(
                &shared,
                "chat::tests::interrupt_and_close_work_while_stdin_write_is_blocked",
            );
            let payload = "x".repeat(4 * 1024 * 1024);
            let (done_tx, done_rx) = mpsc::channel();
            let sender = {
                let shared = shared.clone();
                std::thread::spawn(move || {
                    let _ = done_tx.send(Chat::send(&shared, payload, vec![]));
                })
            };
            assert_eq!(next(&rx), TurnStart);
            // Give the writer thread time to fill the pipe buffer and block in write_all.
            std::thread::sleep(Duration::from_millis(200));

            let (ctl_tx, ctl_rx) = mpsc::channel();
            let ctl = {
                let chats = chats.clone();
                std::thread::spawn(move || {
                    if do_close {
                        chats.close(id);
                    } else {
                        chats.interrupt(id).unwrap();
                    }
                    let _ = ctl_tx.send(());
                })
            };
            assert!(
                ctl_rx.recv_timeout(Duration::from_secs(2)).is_ok(),
                "{id}: control operation hung while stdin write was blocked"
            );
            ctl.join().unwrap();
            assert_eq!(
                rx.recv_timeout(Duration::from_secs(2)).unwrap(),
                TurnEnd {
                    session_id: None,
                    interrupted: true
                }
            );
            let send_res = done_rx
                .recv_timeout(Duration::from_secs(2))
                .expect("blocked send did not unblock after interrupt/close");
            assert!(send_res.is_err());
            sender.join().unwrap();
            if do_close {
                assert!(chats.get(id).is_err());
            } else {
                chats.close(id);
            }
        }
    }

    #[test]
    fn interrupt_turn_matches_turn_id_and_fences_expired_send() {
        let chats = Chats::default();
        let (claude, rx) = start(&chats, "a", Agent::Claude);
        launch_fixture(&claude, "claude");

        // Turn 1 completes normally.
        chats.send_text_for_turn("a", 1, "first".into()).unwrap();
        assert_eq!(next(&rx), TurnStart);
        assert!(matches!(next(&rx), PermissionRequest { id, .. } if id == "r1"));
        Chat::answer(&claude, "r1", true, false).unwrap();
        assert_eq!(next(&rx), TextDelta { text: "allow".into() });
        assert_eq!(
            next(&rx),
            TurnEnd {
                session_id: Some("abc".into()),
                interrupted: false
            }
        );

        // Turn 2 starts; a late interrupt for turn 1 must leave turn 2 running.
        chats.send_text_for_turn("a", 2, "second".into()).unwrap();
        assert_eq!(next(&rx), TurnStart);
        assert!(matches!(next(&rx), PermissionRequest { id, .. } if id == "r1"));
        assert_eq!(chats.interrupt_turn("a", 1), Ok(false));
        assert!(rx.try_recv().is_err());
        Chat::answer(&claude, "r1", true, false).unwrap();
        assert_eq!(next(&rx), TextDelta { text: "allow".into() });
        assert_eq!(
            next(&rx),
            TurnEnd {
                session_id: Some("abc".into()),
                interrupted: false
            }
        );

        // Interrupting the active turn id stops it.
        chats.send_text_for_turn("a", 3, "third".into()).unwrap();
        assert_eq!(next(&rx), TurnStart);
        assert!(matches!(next(&rx), PermissionRequest { id, .. } if id == "r1"));
        assert_eq!(chats.interrupt_turn("a", 3), Ok(true));
        assert_eq!(
            next(&rx),
            TurnEnd {
                session_id: Some("abc".into()),
                interrupted: true
            }
        );
        assert!(Chat::answer(&claude, "r1", true, false).is_err());

        // An interrupt for turn 4 before send_text_for_turn(4) arrives rejects turn 4,
        // while turn 5 still starts normally.
        assert_eq!(chats.interrupt_turn("a", 4), Ok(false));
        assert!(chats.send_text_for_turn("a", 4, "stale".into()).is_err());
        assert!(rx.try_recv().is_err());
        launch_fixture(&claude, "claude");
        chats.send_text_for_turn("a", 5, "fresh".into()).unwrap();
        assert_eq!(next(&rx), TurnStart);
        chats.close("a");
    }
}
