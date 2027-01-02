// First: its tr! macro is used by the modules below.
#[macro_use]
pub mod i18n;
pub mod accounts;
pub mod api_bots;
pub mod artifacts;
pub mod agent_browser;
pub mod agent_catalog;
pub mod docker;
pub mod docker_hosts;
pub mod review;
mod after_update;
mod spoken_now;
mod background;
pub mod agents;
pub mod agent_calls;
mod autocorrect;
mod bot_calls;
pub mod brake;
pub mod conflicts;
pub mod call_timings;
pub mod apns;
pub mod automations;
pub mod backend;
pub mod browser;
pub mod chat;
pub mod chat_history;
pub mod check_changed;
pub mod chatgpt_dot;
pub mod ci_return;
#[cfg(desk_computer)]
pub mod computer;
pub mod chat_mcp;
pub mod local_grounder;
mod local_worker;
mod persistent;
mod persistent_tools;
pub mod claude_import;
pub mod claude_projects;
mod admin;
pub mod cloud;
pub mod coffee;
pub mod context_open;
pub mod conversations;
mod core_temps;
mod cpu;
pub mod delegation;
pub mod session_cleanup;
// The helper (fans-helper) uses the writing half.
#[allow(dead_code)]
mod fan_control;
mod fans;
#[cfg(target_os = "macos")]
mod smc;
// The systemd half is for Linux; its tests run everywhere.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod thermal;
pub mod discovery;
pub mod drag;
pub mod dropdown;
pub mod env;
pub mod freefall;
pub mod front;
pub mod git;
mod gesture_environment;
pub mod github;
mod gpu;
pub mod guardian;
pub mod heavy;
mod shells;
pub mod hooks;
pub mod layout;
pub mod lenses;
pub mod linux_webview;
pub mod lock;
pub mod mirror;
#[cfg(target_os = "macos")]
#[doc(hidden)]
pub mod mac_keys;
pub mod mcp;
pub mod mcp_proxy;
pub mod memory;
pub mod model_benchmarks;
pub mod rejected;
pub mod native;
pub mod browser_extensions;
pub mod browser_tool;
pub mod native_browser;
pub mod stage;
mod stall;
pub mod new_project;
pub mod onboarding;
mod one_copy;
mod text_file;
#[cfg(target_os = "linux")]
mod pam;
pub mod preview;
pub mod process_guard;
pub mod file_panel;
pub mod file_panel_preview;
pub mod flow;
pub mod project;
pub mod chat_secrets;
pub mod manager_ledger;
pub mod project_memory;
pub mod project_rules;
pub mod prompt_ai;
pub mod pty;
pub mod push_server;
pub mod peer;
pub mod phone;
pub mod pictures;
mod phone_host;
mod phone_window;
pub mod remote;
pub mod remote_audio;
pub mod remote_audio_codex;
pub mod remote_delivery;
pub mod remote_hosts;
mod remarks;
pub mod restore;
pub mod serve;
pub mod router;
pub mod routing_runtime;
mod run_meter;
mod screen;
pub mod servers;
pub mod server_activity;
mod skills_probe;
mod spent;
pub mod state_watch;
mod tiles;
pub mod temp_chat;
mod terminal_state;
pub mod tmux;
pub mod wg_tunnel;
mod window_place;
pub mod worktree_disk;
pub mod update;
pub mod usage;
mod claude_call;
#[cfg(feature = "voice")]
mod voice;
mod within;
pub mod manager;
pub mod orchestrator;
mod owner;
pub mod owner_events;
pub mod inbox;
mod mac_notices;
pub mod evening;
pub mod workflow;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, Response};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

/// Coffee state lives in its own managed value so the guard thread can reach it.
pub struct AppCoffee(pub coffee::Coffee);
/// Cloud consents, usage-cost measurement, providers, and active cloud runs.
pub struct AppCloud(pub Arc<cloud::Runtime>);

/// Active `docker logs -f` streams, stopped on demand and on app exit.
#[derive(Default)]
struct DockerLogs(Mutex<(u32, std::collections::HashMap<u32, docker::LogStream>)>);

pub(crate) struct App {
    pub(crate) sessions: backend::Backend,
    hooks: hooks::HookFiles,
    pub(crate) layout_path: PathBuf,
    /// Claude's `$VISUAL` wrapper for Ctrl+G (prompt_ai.rs); None if not written.
    prompt_editor: Option<PathBuf>,
    /// tmux's right-click menu is on (Options); see `Tmux::reload_config`.
    tmux_menu: AtomicBool,
    /// Remember main window monitor, position and size (Options).
    win_place: AtomicBool,
    /// Serializes open_session checks and spawns so concurrent Run launches get distinct instances.
    open_lock: Mutex<tiles::Tiles>,
    said: terminal_state::Terminals,
    /// Live keyboard bindings used by the macOS Cmd+Q / Cmd+Shift+Q event monitor.
    #[cfg(target_os = "macos")]
    mac_keys_map: Arc<Mutex<std::collections::BTreeMap<String, String>>>,
    _watcher: Mutex<Option<notify::RecommendedWatcher>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Bootstrap {
    layout: layout::Layout,
    sessions: Vec<tiles::Tile>,
    states: Vec<hooks::SessionState>,
    home: String,
    /// First word of the local macOS account's full name, never an agent identity.
    owner_first_name: Option<String>,
    /// Where "new project" suggests creating folders until one is chosen.
    projects_dir: String,
    /// Sessions outlive desk (tmux); false on Windows, where they end with it.
    persistent: bool,
    /// macOS or Linux without tmux: native sessions until it is installed.
    tmux_missing: bool,
    /// App version compiled into the binary (`Cargo.toml`).
    version: String,
    /// True for dev builds (`Desk Dev`, `local.desk2.app.dev`, `desk-dev`).
    is_dev: bool,
    /// Active data/support directory (`desk` vs `desk-dev`, or `DESK_SUPPORT_DIR`).
    support_dir: String,
    /// Active tmux socket name (`desk` vs `desk-dev`).
    tmux_socket: String,
    /// Linux Wayland session where global shortcuts outside Desk are blocked.
    wayland: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TileInfo {
    missing: bool,
    worktree_of: Option<String>,
    path: String,
    branch: Option<String>,
    dirty_count: Option<u32>,
}

#[tauri::command]
fn changelog_text() -> &'static str {
    include_str!("../../../../CHANGELOG.md")
}

#[tauri::command(async)]
fn tmux_available(app: State<App>) -> bool {
    !app.sessions.tmux_missing()
}

#[tauri::command]
fn bootstrap(app: State<App>, chats: State<chat::Chats>) -> Bootstrap {
    let layout = layout::load(&app.layout_path);
    i18n::set(&layout.language);
    Bootstrap {
        layout,
        sessions: app.tiles(&chats),
        persistent: app.sessions.persistent(),
        tmux_missing: app.sessions.tmux_missing(),
        states: app.states(&chats),
        home: env::home().display().to_string(),
        owner_first_name: owner::first_name(),
        projects_dir: new_project::default_parent(&env::home())
            .display()
            .to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        is_dev: env::is_dev(),
        support_dir: env::support_dir().display().to_string(),
        tmux_socket: env::tmux_socket().to_string(),
        wayland: dropdown::is_wayland(),
    }
}

#[tauri::command(async)]
fn onboarding_status(app: State<App>, remote: State<remote::RemoteState>, lock: State<lock::Lock>) -> Result<onboarding::Snapshot, String> {
    if lock.is_locked() { return Err("Desk is locked".into()); }
    onboarding::snapshot(&env::support_dir(), &env::home(), &onboarding::read_layout(&app.layout_path)?, !remote.devices().is_empty())
}

#[tauri::command]
fn onboarding_mark_shown(lock: State<lock::Lock>) -> Result<onboarding::Settings, String> {
    if lock.is_locked() { return Err("Desk is locked".into()); }
    onboarding::mark_shown(&env::support_dir())
}

#[tauri::command]
fn onboarding_save(app: State<App>, lock: State<lock::Lock>, remote: State<remote::RemoteState>, patch: onboarding::Patch) -> Result<onboarding::Settings, String> {
    if lock.is_locked() { return Err("Desk is locked".into()); }
    let agents = agents::list_available(&onboarding::read_layout(&app.layout_path)?.agents);
    onboarding::save(&env::support_dir(), &app.layout_path, patch, &agents, !remote.devices().is_empty())
}

#[tauri::command]
fn onboarding_import_legacy(app: State<App>, lock: State<lock::Lock>) -> Result<onboarding::Settings, String> {
    if lock.is_locked() { return Err("Desk is locked".into()); }
    onboarding::import_legacy(&env::support_dir(), &app.layout_path)
}

#[tauri::command]
fn full_disk_access() -> onboarding::permissions::Status {
    onboarding::permissions::full_disk()
}

#[tauri::command]
async fn onboarding_open_permission(lock: State<'_, lock::Lock>, permission: onboarding::permissions::Permission) -> Result<(), String> {
    if lock.is_locked() { return Err("Desk is locked".into()); }
    tauri::async_runtime::spawn_blocking(move || onboarding::permissions::open(permission))
        .await
        .map_err(|e| e.to_string())?
}

/// Phone approvals for tmux Claude sessions. The PermissionRequest hook (see
/// hooks.rs) records a request under its own id and waits for a decision file
/// for exactly that id, so an answer is bound to the request it was shown for;
/// no keystroke is ever sent to a pane.
#[derive(Default)]
struct PermissionGate;

impl PermissionGate {
    fn list(&self, state_dir: &Path) -> Vec<remote::PermissionRequest> {
        hooks::read_pending_requests(state_dir, remote::now())
            .into_iter()
            .map(|p| remote::PermissionRequest {
                id: p.id,
                slug: p.slug,
                message: p.message,
                tool: p.tool,
                input: p.input,
                input_truncated: p.input_truncated,
                ts: p.ts,
                agent: None,
                expires_at: None,
            })
            .collect()
    }

    /// Unknown, stale, consumed or already answered ids are refused.
    fn answer(&self, state_dir: &Path, id: &str, allow: bool) -> Result<(), String> {
        hooks::answer_request(state_dir, id, allow, remote::now())
    }
}

/// What the phone may do (remote.rs), through the same backend and hook state
/// as the window.
struct AppBridge {
    app: AppHandle,
    permissions: PermissionGate,
    /// Open voice calls: call id -> the collector of the agent's current turn.
    calls: Mutex<std::collections::HashMap<String, Arc<remote::TurnWaiter>>>,
    /// Pending greeting per call id so `CallAudio` can speak it via Reverb-TTS.
    call_greetings: Mutex<std::collections::HashMap<String, String>>,
}

/// Wait for `turn`'s hard limit and interrupt the chat only if that same turn
/// is still active (never interrupting a successor turn).
fn fire_call_watchdog(
    waiter: &remote::TurnWaiter,
    chats: &chat::Chats,
    call_id: &str,
    turn: u64,
    limit: std::time::Duration,
) -> bool {
    if waiter.limit_reached(turn, limit) {
        chats.interrupt_turn(call_id, turn).unwrap_or(false)
    } else {
        false
    }
}

/// What the chat of a call tells about its turn.
fn collect_call_event(turn: &remote::TurnWaiter, event: chat::ChatEvent) {
    use chat::ChatEvent;
    match event {
        ChatEvent::TextDelta { text } => turn.push(&text),
        ChatEvent::ThinkingDelta { .. } => turn.set_activity(Some(remote::thinking_activity())),
        ChatEvent::ToolCall { name, input, .. } => {
            turn.act();
            turn.separate_text();
            turn.set_activity(Some(remote::describe_tool_activity(&name, &input)));
        }
        ChatEvent::ToolResult { .. } => turn.set_activity(Some(remote::thinking_activity())),
        ChatEvent::MessageTaken { .. } => turn.taken(),
        ChatEvent::Compaction { state: chat::CompactionState::Running, .. } => {
            turn.set_activity(Some(remote::compacting_activity()));
        }
        ChatEvent::ClaudeQuota { status: chat::ClaudeQuotaStatus::CreditsRequired, .. } => {
            turn.fail(tr!(
                "Skończył się limit konta Claude na komputerze.",
                "The Claude account limit on the computer is used up."
            ).into());
        }
        ChatEvent::Error { message } => turn.fail(message),
        ChatEvent::TurnEnd { interrupted, .. } => turn.finish(interrupted),
        _ => {}
    }
}

/// The agent of a call answers for the ear, not for the eye: it hears so with everything that is said to it.
fn say_in_call(chats: &chat::Chats, call_id: &str, turn: u64, text: &str) -> Result<(), String> {
    chats.send_text_for_turn(call_id, turn, remote::spoken_words(text))
}

/// Words said while the agent of a call works. Claude takes them into its turn. Another agent is interrupted for them,
/// but only while it has not used a tool: work that stops halfway is worse than an answer that comes later.
fn add_to_call_turn(waiter: &remote::TurnWaiter, chats: &chat::Chats, call_id: &str, text: &str) -> remote::Added {
    let turn = waiter.turn();
    if !waiter.give(turn) {
        return remote::Added::Later;
    }
    if chats.steer_text_for_turn(call_id, turn, remote::added_words(text)).is_ok() {
        return remote::Added::Taken;
    }
    waiter.take_back(turn);
    match chats.interrupt_turn_if(call_id, turn, || waiter.untouched(turn)) {
        Ok(true) => remote::Added::Restart,
        _ => remote::Added::Later,
    }
}

impl AppBridge {
    fn new(app: AppHandle) -> Self {
        Self {
            app,
            permissions: PermissionGate::default(),
            calls: Mutex::new(std::collections::HashMap::new()),
            call_greetings: Mutex::new(std::collections::HashMap::new()),
        }
    }

    fn finish_started_call(&self, started: remote::StartedCall) -> remote::StartedCall {
        if let Some(greet) = started.greeting.as_ref().filter(|g| !g.trim().is_empty()) {
            self.call_greetings
                .lock()
                .unwrap()
                .insert(started.call_id.clone(), greet.clone());
        }
        #[cfg(feature = "voice")]
        {
            if let Some(tts) = self.app.try_state::<voice::tts::Tts>() {
                tts.warm_remote_reverb();
            }
            if let Some(stt) = self.app.try_state::<voice::stt::Stt>() {
                stt.warm(&self.app);
            }
        }
        started
    }

    fn call_waiter(&self, call_id: &str) -> Result<Arc<remote::TurnWaiter>, String> {
        self.calls
            .lock()
            .unwrap()
            .get(call_id)
            .cloned()
            .ok_or_else(|| "no such call".to_string())
    }
}

fn computer_name() -> String {
    #[cfg(windows)]
    if let Ok(name) = std::env::var("COMPUTERNAME") {
        let name = name.trim();
        if !name.is_empty() {
            return name.to_string();
        }
    }
    #[cfg(unix)]
    if let Some(bin) = ["/bin/hostname", "/usr/bin/hostname"]
        .into_iter()
        .find(|p| Path::new(p).is_file())
        && let Ok(out) = crate::background::command(bin).output()
        && out.status.success()
    {
        let raw = String::from_utf8_lossy(&out.stdout);
        let trimmed = raw.trim();
        let cleaned = trimmed.strip_suffix(".local").unwrap_or(trimmed).trim();
        if !cleaned.is_empty() {
            return cleaned.to_string();
        }
    }
    for key in ["HOSTNAME", "COMPUTERNAME"] {
        if let Ok(name) = std::env::var(key) {
            let name = name.trim();
            if !name.is_empty() {
                return name.to_string();
            }
        }
    }
    "Desk".to_string()
}

fn build_remote_sessions(handle: &AppHandle) -> Vec<remote::RemoteSession> {
    let app = handle.state::<App>();
    let states = app.states(&handle.state::<chat::Chats>());
    app.sessions
        .list()
        .into_iter()
        .map(|s| {
            let hook = states.iter().find(|x| x.slug == s.slug);
            let state = hook.and_then(|x| {
                serde_json::to_value(x.state).ok()?.as_str().map(str::to_string)
            });
            let branch = git::branch(Path::new(&s.path));
            let last_active_ts = hook.map(|x| x.ts);
            remote::RemoteSession {
                slug: s.slug,
                path: s.path,
                agent: s.agent,
                instance: s.instance,
                state,
                branch,
                last_active_ts,
            }
        })
        .collect()
}

/// So long without a key or a move of the mouse means that the owner went away, and perhaps left an agent a task.
const OWNER_LEFT_SECS: u64 = 10 * 60;

/// Resolves the agent, binary name and account provider for a generic phone call (`call_start`).
/// When an incoming call specifies an agent (e.g. `codex`, `gemini`, `agy`, `opencode`), that exact
/// agent answers instead of silently falling back to Claude.
fn resolve_phone_call_agent(
    requested: Option<&str>,
    has_agy: bool,
) -> Result<(chat::Agent, String, &'static str), String> {
    use chat::Agent;
    match requested.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("claude") => Ok((Agent::Claude, env::claude_bin().to_string(), "claude")),
        Some("codex") => Ok((Agent::Codex, "codex".into(), "codex")),
        Some("gemini") => Ok((Agent::Gemini, "gemini".into(), "gemini")),
        Some("agy" | "antigravity") => {
            if has_agy {
                Ok((Agent::Gemini, "agy".into(), "agy"))
            } else {
                Err("Antigravity nie jest zainstalowane.".into())
            }
        }
        Some("opencode") => Ok((Agent::Opencode, "opencode".into(), "opencode")),
        Some(other) => Err(format!("Nieobsługiwany agent połączenia: {other}")),
    }
}

fn call_allows_openai(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<App>() else { return false };
    let layout = layout::load(&state.layout_path);
    remote_audio_codex::call_voice_allows_openai(&layout.call_voice, &layout.call_voice_consent)
}

impl remote::Bridge for AppBridge {
    fn sessions(&self) -> Vec<remote::RemoteSession> {
        build_remote_sessions(&self.app)
    }

    fn desk_info(&self) -> remote::DeskInfo {
        let sessions = self.sessions();
        let (worktrees, active_sessions) = remote::summarize_sessions(&sessions);
        remote::DeskInfo {
            name: computer_name(),
            os: remote::host_os(),
            worktrees,
            active_sessions,
        }
    }

    fn read_lines(&self, slug: &str, lines: u32) -> Result<String, String> {
        self.app.state::<App>().sessions.capture(slug, lines)
    }

    fn send_text(&self, slug: &str, text: &str) -> Result<(), String> {
        // The execution boundary: a request that passed the check just before the lock
        // came down must still not type into a terminal.
        if self.locked() {
            return Err("desk is locked".into());
        }
        self.app.state::<App>().sessions.send_text(slug, text)
    }

    fn locked(&self) -> bool {
        self.app.state::<lock::Lock>().is_locked()
    }

    fn call_committed(&self, incoming_id: &str) {
        // The ring is now the phone's: the desktop stops ringing only after that is certain.
        let _ = self.app.emit("call://remote-handled", incoming_id);
    }

    fn permissions(&self) -> Vec<remote::PermissionRequest> {
        let app = self.app.state::<App>();
        let mut all = self.permissions.list(&app.hooks.state_dir);
        if let Some(mcp) = self.app.try_state::<mcp::AppMcp>() {
            all.extend(mcp.0.pending_as_remote_permissions());
        }
        all
    }

    /// Answers the hook or MCP write approval waiting for exactly this request id.
    fn answer_permission(&self, id: &str, allow: bool) -> Result<(), String> {
        if self.locked() {
            return Err("desk is locked".into());
        }
        if id.starts_with("mcp-") {
            let mcp = self.app.state::<mcp::AppMcp>();
            return answer_tool(&self.app, &mcp.0, id, allow, "phone").map_err(|e| if e == mcp::NO_SUCH_APPROVAL { "stale".into() } else { e });
        }
        let app = self.app.state::<App>();
        self.permissions.answer(&app.hooks.state_dir, id, allow)
    }

    /// Same rules as the desktop call engine: a known project runs in Ask mode,
    /// unscoped calls get a private tool-free chat. Nobody can answer a prompt on a phone
    /// call, so permission requests are refused.
    fn call_start(
        &self,
        project: Option<&str>,
        incoming_id: Option<&str>,
    ) -> Result<remote::StartedCall, String> {
        use chat::{Agent, ChatEvent, Chats, Config, Permission};
        if let Some(id) = incoming_id.filter(|id| agent_calls::is_call(&self.app, id)) {
            return agent_calls::answer(&self.app, id).map(|s| self.finish_started_call(s));
        }
        if let Some(id) = incoming_id.filter(|id| bot_calls::is_call(id)) {
            return bot_calls::answer(&self.app, id).map(|s| self.finish_started_call(s));
        }
        if self.app.state::<lock::Lock>().is_locked() {
            return Err("desk is locked".into());
        }
        let mut project = project.map(str::to_string);
        let mut greeting = None;
        // Look at the ring now, take it only once the thread is open: a refused
        // project or a missing claude must not lose it.
        let mut ring = None;
        if let Some(id) = incoming_id {
            let call = self
                .app
                .state::<remote::PendingCalls>()
                .peek(id, remote::now())
                .ok_or("that call is no longer ringing")?;
            project = call.project.clone();
            greeting = Some(call.reason.clone()).filter(|r| !r.trim().is_empty());
            ring = Some(call);
        }
        let (cwd, permission) = match &project {
            Some(p) => {
                let (home, layout_path, workflow) = call_project_sources(&self.app);
                let allowed = known_project_paths(&home, &layout_path, workflow);
                (remote::resolve_call_project(p, &allowed)?, Permission::Ask)
            }
            None => (PathBuf::new(), Permission::Read),
        };
        let (agent, program_name, account_agent) = resolve_phone_call_agent(
            ring.as_ref().map(|c| c.agent.as_str()),
            agents::which("agy").is_some(),
        )?;
        let program = agents::which(&program_name)
            .ok_or_else(|| format!("{program_name} not found"))?;
        let env_vars = accounts::env_for(&env::support_dir(), &env::home(), account_agent, None)?;
        let call_id = format!("call-{:016x}", rand::random::<u64>());
        let waiter = Arc::new(remote::TurnWaiter::default());
        let sink = waiter.clone();
        let (handle, chat) = (self.app.clone(), call_id.clone());
        self.app.state::<Chats>().open(
            call_id.clone(),
            Config {
                computer: self.app.state::<mcp::AppMcp>().0.register_computer_session(account_agent, &cwd.to_string_lossy(), permission == Permission::Read, None)?,
                agent,
                program,
                cwd: cwd.clone(),
                model: None,
                effort: matches!(agent, Agent::Claude | Agent::Codex).then(|| "low".into()),
                permission,
                env: env_vars,
                disabled_mcp:vec![], mcp: Default::default(), acp: None,
            },
            move |event| match event {
                ChatEvent::PermissionRequest { id, .. } => {
                    // The event fires under the chat's lock: answer from another thread.
                    let (handle, chat) = (handle.clone(), chat.clone());
                    std::thread::spawn(move || {
                        let _ = handle.state::<Chats>().answer(&chat, &id, false);
                    });
                }
                event => collect_call_event(&sink, event),
            },
        )?;
        // The desktop's ring stops once the phone has picked up. If someone else
        // answered it meanwhile, this call must not open a second thread.
        if let Some(call) = ring {
            // Only the very offer that was looked at: a newer ring under the same id stays.
            let taken = self
                .app
                .state::<remote::PendingCalls>()
                .take_exact(&call, remote::now());
            if taken.is_none() {
                self.app.state::<Chats>().close(&call_id);
                return Err("that call is no longer ringing".into());
            }
            // `call://remote-handled` goes out from `call_committed`, once the call is registered.
        }
        self.calls.lock().unwrap().insert(call_id.clone(), waiter);
        // Pre-warm the call agent (and local voice engines if installed) while the user starts speaking
        // so turn 1 does not wait for CLI or model startup.
        let (warm_app, warm_id) = (self.app.clone(), call_id.clone());
        std::thread::spawn(move || {
            let _ = warm_app.state::<Chats>().warm(&warm_id);
            #[cfg(feature = "voice")]
            {
                if let Some(tts) = warm_app.try_state::<voice::tts::Tts>() {
                    tts.warm_remote_reverb();
                }
                if let Some(stt) = warm_app.try_state::<voice::stt::Stt>() {
                    stt.warm(&warm_app);
                }
            }
        });
        Ok(self.finish_started_call(remote::StartedCall {
            call_id,
            project: project.map(|_| cwd.to_string_lossy().into_owned()),
            greeting,
        }))
    }

    fn call_agent_is_codex(&self, call_id: &str) -> bool {
        if bot_calls::is_call(call_id) {
            // Bot calls have their own consent, checked before answering and before sending words.
            return false;
        }
        if agent_calls::is_call(&self.app, call_id) {
            return agent_calls::uses_codex(&self.app, call_id);
        }
        self.app.state::<chat::Chats>().info(call_id).is_some_and(|(agent, _, _)| agent == chat::Agent::Codex)
    }

    fn call_say(&self, call_id: &str, text: &str) -> Result<String, String> {
        if self.app.state::<lock::Lock>().is_locked() {
            return Err("desk is locked".into());
        }
        if agent_calls::is_call(&self.app, call_id) { return agent_calls::say(&self.app, call_id, text, true); }
        if bot_calls::is_call(call_id) { return bot_calls::say(&self.app, call_id, text); }
        let waiter = self.call_waiter(call_id)?;
        let chats = self.app.state::<chat::Chats>();
        let turn = if text.trim().is_empty() {
            // The phone's earlier request timed out: keep waiting for that turn.
            waiter.running_turn().ok_or_else(|| "no turn is running".to_string())?
        } else {
            let turn = waiter.begin()?;
            // The hard limit holds even if the phone never asks again. Its clock starts with
            // the turn, before the (possibly blocking) send.
            let (watched, app, chat) = (waiter.clone(), self.app.clone(), call_id.to_string());
            std::thread::spawn(move || {
                let chats = app.state::<chat::Chats>();
                fire_call_watchdog(
                    &watched,
                    &chats,
                    &chat,
                    turn,
                    remote::CALL_TURN_HARD_LIMIT,
                );
            });
            if let Err(e) = say_in_call(&chats, call_id, turn, text) {
                if waiter.turn() == turn {
                    waiter.cancel();
                }
                return Err(e);
            }
            turn
        };
        waiter.wait_turn(turn, remote::CALL_TURN_TIMEOUT)
    }

    fn call_add(&self, call_id: &str, text: &str) -> Result<remote::Added, String> {
        if self.app.state::<lock::Lock>().is_locked() {
            return Err("desk is locked".into());
        }
        if agent_calls::is_call(&self.app, call_id) { return agent_calls::add(&self.app, call_id, text); }
        if bot_calls::is_call(call_id) { return bot_calls::add(&self.app, call_id, text); }
        Ok(add_to_call_turn(&*self.call_waiter(call_id)?, &self.app.state::<chat::Chats>(), call_id, text))
    }

    fn call_stop(&self, call_id: &str) -> Result<(), String> {
        if self.app.state::<lock::Lock>().is_locked() {
            return Err("desk is locked".into());
        }
        if agent_calls::is_call(&self.app, call_id) { return agent_calls::stop(&self.app, call_id); }
        if bot_calls::is_call(call_id) { return bot_calls::stop(&self.app, call_id); }
        let waiter = self.call_waiter(call_id)?;
        let (turn, chats) = (waiter.turn(), self.app.state::<chat::Chats>());
        if waiter.in_progress() && !chats.interrupt_turn_if(call_id, turn, || true)? && waiter.in_progress() {
            // The request has not reached the agent yet, and must not any more.
            chats.interrupt_turn(call_id, turn)?;
        }
        Ok(())
    }

    fn call_capabilities(&self) -> Vec<String> {
        let mut caps = vec!["progress".into()];
        if let Some(voice) = self.call_audio_ready() {
            caps.push("audio".into());
            caps.push(voice.into());
        } else {
            caps.push("reverb_missing".into());
        }
        caps
    }

    fn call_voice_engine(&self) -> &'static str {
        let Some(app) = self.app.try_state::<App>() else {
            return remote_audio_codex::CALL_VOICE_AUTO;
        };
        let layout = layout::load(&app.layout_path);
        remote_audio_codex::normalize_call_voice(&layout.call_voice)
    }

    fn call_voice_consent(&self) -> &'static str {
        let Some(app) = self.app.try_state::<App>() else {
            return remote_audio_codex::CALL_VOICE_CONSENT_UNSET;
        };
        let layout = layout::load(&app.layout_path);
        remote_audio_codex::normalize_call_voice_consent(&layout.call_voice_consent)
    }

    fn call_voice_allows_openai(&self) -> bool {
        call_allows_openai(&self.app)
    }

    fn call_voice_allows_openai_for(&self, call: &str) -> bool {
        self.call_voice_allows_openai()
            && (!bot_calls::is_call(call) || bot_calls::allows_openai(&self.app, call))
    }

    fn call_voice_changed_rx(&self) -> Option<tokio::sync::watch::Receiver<u64>> {
        Some(remote_audio_codex::subscribe_call_voice_policy())
    }

    fn call_voice_decision(&self) -> remote_audio_codex::CallVoiceStatus {
        let choice = self.call_voice_engine();
        let consent = self.call_voice_consent();
        if choice == remote_audio_codex::CALL_VOICE_LOCAL {
            return remote_audio_codex::decide_call_voice(
                choice,
                consent,
                &remote_audio_codex::CodexProbe::default(),
            );
        }
        let program = self.call_codex_program();
        let account = resolve_codex_call_account();
        let Some((account_id, env_vars)) = account else {
            return remote_audio_codex::decide_call_voice(
                choice,
                consent,
                &remote_audio_codex::CodexProbe {
                    installed: program.is_some(),
                    chatgpt_plan: false,
                    ..Default::default()
                },
            );
        };
        if let Some(probe) =
            remote_audio_codex::cached_codex_probe(program.as_deref(), &account_id)
        {
            return remote_audio_codex::decide_call_voice(choice, consent, &probe);
        }
        // Cold cache: run the bounded probe synchronously through Tauri's runtime so UI, WebRTC,
        // and Codex STT always follow the exact same decision (never guessing optimistically).
        let probe = tauri::async_runtime::block_on(remote_audio_codex::probe_codex_cached(
            program,
            account_id,
            env_vars,
            false,
        ));
        remote_audio_codex::decide_call_voice(choice, consent, &probe)
    }

    fn call_voice_decision_for(&self, call: &str) -> remote_audio_codex::CallVoiceStatus {
        if bot_calls::is_call(call) && !bot_calls::allows_openai(&self.app, call) {
            let mut local = remote_audio_codex::decide_call_voice(
                remote_audio_codex::CALL_VOICE_LOCAL,
                "",
                &remote_audio_codex::CodexProbe::default(),
            );
            if self.call_voice_allows_openai() {
                local.reason = "bot_no_consent".into();
            }
            return local;
        }
        // On a new call, if the previous cached probe reported an exhausted Codex rate limit,
        // re-probe fresh so the call immediately returns to live voice once the limit resets.
        let program = self.call_codex_program();
        if let Some((account_id, _)) = resolve_codex_call_account()
            && let Some(cached) =
                remote_audio_codex::cached_codex_probe(program.as_deref(), &account_id)
            && !cached.has_free_limit
        {
            remote_audio_codex::invalidate_probe_cache();
        }
        self.call_voice_decision()
    }

    fn call_codex_reset_at(&self) -> Option<u64> {
        remote_audio_codex::last_rate_limit_reset_at()
    }

    fn call_allow_bot_openai(&self, call_id: &str) -> Result<(), String> {
        bot_calls::allow_ring_openai(&self.app, call_id)
    }

    fn call_agent_meta(&self, call_id: &str) -> (String, String) {
        if bot_calls::is_call(call_id) {
            return bot_calls::meta(&self.app, call_id).unwrap_or_default();
        }
        if agent_calls::is_call(&self.app, call_id) {
            return agent_calls::meta(&self.app, call_id).unwrap_or_default();
        }
        self.app
            .state::<chat::Chats>()
            .agent_and_model(call_id)
            .unwrap_or_default()
    }

    fn call_record_timing(&self, entry: call_timings::CallTimingEntry) {
        std::thread::spawn(move || {
            call_timings::record(&env::support_dir(), entry);
        });
    }

    fn call_voice_should_use_codex(&self) -> bool {
        self.call_voice_decision().effective == remote_audio_codex::CALL_VOICE_CODEX
    }

    fn call_voice_notify_consent_needed(&self) {
        if self.call_codex_program().is_some() {
            let _ = self.app.emit_to("main", "call-voice://consent-needed", ());
        }
    }

    fn call_audio_local_ready(&self) -> bool {
        #[cfg(feature = "voice")]
        {
            let tts_ok = self
                .app
                .try_state::<voice::tts::Tts>()
                .is_some_and(|tts| tts.reverb_available());
            let stt_ok = voice::stt::Stt::has_local_model(&self.app);
            return tts_ok && stt_ok;
        }
        #[cfg(not(feature = "voice"))]
        false
    }

    fn call_codex_program(&self) -> Option<PathBuf> {
        agents::which("codex")
    }

    fn call_codex_env(&self) -> Vec<(String, String)> {
        resolve_codex_call_account()
            .map(|(_, env)| env)
            // The account may have become ineligible after the readiness probe.
            .unwrap_or_else(|| vec![("DESK_API_ACCOUNT".into(), String::new())])
    }

    fn call_codex_context(&self, call_id: &str) -> Option<String> {
        if bot_calls::is_call(call_id) {
            Some("Rozmowa z botem Deska.".into())
        } else if agent_calls::is_call(&self.app, call_id) {
            Some("Rozmowa z działającą sesją agenta w Desku.".into())
        } else {
            Some("Rozmowa z głównym agentem Deska.".into())
        }
    }

    fn call_audio_codex_stt_ready(&self) -> bool {
        #[cfg(feature = "voice")]
        {
            return self.call_voice_decision().permits_codex_stt()
                && self.call_codex_program().is_some()
                && self
                    .app
                    .try_state::<voice::tts::Tts>()
                    .is_some_and(|tts| tts.reverb_available());
        }
        #[cfg(not(feature = "voice"))]
        false
    }

    fn call_audio_ready(&self) -> Option<&'static str> {
        let decision = self.call_voice_decision();
        if decision.effective == remote_audio_codex::CALL_VOICE_CODEX {
            return Some(remote_audio_codex::CALL_VOICE_CODEX);
        }
        if self.call_audio_local_ready() {
            return Some("reverb");
        }
        #[cfg(feature = "voice")]
        if decision.effective == remote_audio_codex::CALL_VOICE_CODEX_STT
            && self.call_codex_program().is_some()
            && self
                .app
                .try_state::<voice::tts::Tts>()
                .is_some_and(|tts| tts.reverb_available())
        {
            return Some("reverb");
        }
        None
    }

    fn call_audio_greeting(&self, call_id: &str) -> Option<String> {
        self.call_greetings.lock().unwrap().remove(call_id)
    }

    fn call_audio_transcribe_codex(
        &self,
        samples: &[f32],
        allow_send: &(dyn Fn() -> bool + Send + Sync),
    ) -> Option<Result<String, String>> {
        #[cfg(feature = "voice")]
        {
            if !allow_send() || !self.call_voice_allows_openai() {
                return None;
            }
            let Some((id, account)) = resolve_codex_call_account() else {
                return Some(Err("Codex account unavailable".into()));
            };
            let still_selected = || allow_send() && resolve_codex_call_account()
                .is_some_and(|(current, env)| current == id && env == account);
            return Some(voice::native_dictate::transcribe_with_codex(
                &self.app,
                &account,
                samples,
                &still_selected,
            ));
        }
        #[cfg(not(feature = "voice"))]
        {
            let _ = (samples, allow_send);
            None
        }
    }

    fn call_audio_transcribe(&self, samples: Vec<f32>) -> Result<String, String> {
        #[cfg(feature = "voice")]
        {
            let stt = self
                .app
                .try_state::<voice::stt::Stt>()
                .ok_or_else(|| "Rozpoznawanie mowy nie jest gotowe".to_string())?;
            return stt.transcribe_pcm(&self.app, samples);
        }
        #[cfg(not(feature = "voice"))]
        {
            let _ = samples;
            Err("Rozpoznawanie mowy nie jest dostępne".into())
        }
    }

    fn dictation_audio_ready(&self) -> bool {
        #[cfg(feature = "voice")]
        {
            voice::stt::Stt::has_local_model(&self.app)
        }
        #[cfg(not(feature = "voice"))]
        false
    }

    fn dictation_audio_partial(&self, samples: Vec<f32>) -> Result<String, String> {
        #[cfg(feature = "voice")]
        {
            let stt = self
                .app
                .try_state::<voice::stt::Stt>()
                .ok_or_else(|| "Rozpoznawanie mowy nie jest gotowe".to_string())?;
            return stt.transcribe_pcm_partial(&self.app, samples);
        }
        #[cfg(not(feature = "voice"))]
        {
            let _ = samples;
            Err("Rozpoznawanie mowy nie jest dostępne".into())
        }
    }

    fn call_audio_synthesize(
        &self,
        call_id: &str,
        text: &str,
        alive: &(dyn Fn() -> bool + Sync),
        on_pcm: &mut dyn FnMut(&[f32]) -> Result<(), String>,
    ) -> Result<(), String> {
        #[cfg(feature = "voice")]
        {
            let tts = self
                .app
                .try_state::<voice::tts::Tts>()
                .ok_or_else(|| "Silnik głosu nie jest gotowy".to_string())?;
            return tts.synthesize_local_16k(call_id, text, alive, on_pcm);
        }
        #[cfg(not(feature = "voice"))]
        {
            let _ = (call_id, text, alive, on_pcm);
            Err("Lokalny głos nie jest dostępny".into())
        }
    }

    fn call_audio_cancel_tts(&self, call_id: &str) {
        #[cfg(feature = "voice")]
        if let Some(tts) = self.app.try_state::<voice::tts::Tts>() {
            tts.cancel_remote_tts_for(call_id);
        }
        #[cfg(not(feature = "voice"))]
        let _ = call_id;
    }

    fn call_cancel_turn(&self, call_id: &str) {
        if agent_calls::is_call(&self.app, call_id) || bot_calls::is_call(call_id) {
            return;
        }
        let _ = self.app.state::<chat::Chats>().interrupt(call_id);
        if let Ok(waiter) = self.call_waiter(call_id) {
            waiter.cancel();
        }
    }

    fn call_progress(&self, call_id: &str) -> Result<remote::CallProgress, String> {
        if self.app.state::<lock::Lock>().is_locked() {
            return Err("desk is locked".into());
        }
        if agent_calls::is_call(&self.app, call_id) {
            return agent_calls::progress(&self.app, call_id);
        }
        if bot_calls::is_call(call_id) {
            return bot_calls::progress(call_id);
        }
        Ok(self.call_waiter(call_id)?.progress())
    }

    fn call_end(&self, call_id: &str) {
        self.call_greetings.lock().unwrap().remove(call_id);
        self.call_audio_cancel_tts(call_id);
        if agent_calls::is_call(&self.app, call_id) { agent_calls::end(&self.app, call_id); return; }
        if bot_calls::is_call(call_id) { bot_calls::end(call_id); return; }
        self.calls.lock().unwrap().remove(call_id);
        self.app.state::<chat::Chats>().close(call_id);
    }

    fn pending_calls(&self) -> Vec<remote::PendingCall> {
        let voice_openai = self.call_voice_allows_openai();
        let mut list = self.app.state::<remote::PendingCalls>().list(remote::now());
        for call in &mut list {
            bot_calls::enrich_pending_call(&self.app, call, voice_openai);
        }
        list
    }

    fn phone(&self, node: &str, action: phone::Action) -> Result<serde_json::Value, String> {
        phone_host::run(&self.app, node, action)
    }

    fn peer(&self, node: &str, ask: peer::Ask, alive: &dyn Fn() -> bool) -> Result<serde_json::Value, String> {
        peer::host::run(&self.app, node, ask, alive)
    }

    fn link_changed(&self) {
        let _ = self.app.emit_to("main", "remote://link", ());
    }

    fn link_code_used(&self) {
        let _ = self.app.emit_to("main", "remote://link-code", ());
    }

    /// Only `Working` counts: a question left without an answer has been told, and may stand all night.
    fn idle(&self) -> bool {
        inbox::left_for(OWNER_LEFT_SECS)
            && !self.app.state::<AppCoffee>().0.held()
            && !somebody_works(&self.app)
            && !heavy_works(&self.app)
            && self.app.state::<remote::PendingCalls>().list(remote::now()).is_empty()
    }

    fn next_wake_secs(&self) -> Option<u32> {
        let now = remote::now();
        let agent = agent_calls::next_wake_secs(&self.app, now);
        let bot = self
            .app
            .try_state::<automations::AppAutomations>()
            .and_then(|a| a.0.next_call_secs(chrono::Local::now().naive_local()));
        match (agent, bot) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }

    fn silence(&self) -> evening::Silence {
        evening::silence(&self.app)
    }

    fn decline_pending_call(&self, id: &str) -> bool {
        if agent_calls::is_call(&self.app, id) { return agent_calls::finish(&self.app, id, "declined").is_ok(); }
        let taken = call_pending_dismiss(self.app.clone(), id.into());
        if taken {
            let _ = self.app.emit("call://remote-handled", id);
        }
        taken
    }
}

/// Does an agent, a bot or a workflow of this computer work now? A session whose terminal is gone does not, whatever
/// it said last.
pub(crate) fn somebody_works(app: &AppHandle) -> bool {
    let (desk, chats) = (app.state::<App>(), app.state::<chat::Chats>());
    let working: Vec<String> = desk.states(&chats).into_iter().filter(|s| s.state == hooks::State::Working).map(|s| s.slug).collect();
    if !chats.running().is_empty() || (!working.is_empty() && desk.tiles(&chats).iter().any(|t| working.contains(&t.info.slug))) {
        return true;
    }
    app.try_state::<flow::host::AppFlows>().is_some_and(|f| f.0.works())
        || app.try_state::<automations::AppAutomations>().is_some_and(|a| a.0.list().iter().any(|b| a.0.runs(&b.id).iter().any(|r| r.status == automations::RunStatus::Running)))
}

/// Does a build or a whole test suite of a session run now, or wait for its turn? An agent often ends its answer and
/// goes on once it is done.
pub(crate) fn heavy_works(app: &AppHandle) -> bool {
    let roots = work_roots(&app.state::<App>(), &app.state::<chat::Chats>());
    app.state::<thermal::Guard>().work_goes_on(&roots)
}

/// Does a session in the cloud work now?
pub(crate) fn cloud_works(app: &AppHandle) -> bool {
    app.try_state::<AppCloud>().is_some_and(|c| c.0.runs().iter().any(|r| r.state.is_active()))
}

/// The desk answered, declined or ignored a ring: the phone must stop ringing too.
#[tauri::command]
fn call_pending_dismiss(app: AppHandle, id: String) -> bool {
    if bot_calls::is_call(&id) { return bot_calls::claim(&app, &id); }
    let taken = app.state::<remote::PendingCalls>().take(&id, remote::now()).is_some();
    if taken && let Some(remote) = app.try_state::<remote::RemoteState>() {
        remote.push().wake();
    }
    taken
}

#[tauri::command]
async fn remote_start(r: State<'_, remote::RemoteState>, lock: State<'_, lock::Lock>) -> Result<remote::RemoteInfo, String> {
    unlocked(&lock)?;
    let info = r.switch_on().await?;
    lock.owner_is_here();
    Ok(info)
}

#[tauri::command]
async fn remote_stop(r: State<'_, remote::RemoteState>) -> Result<(), String> {
    r.switch_off().await
}

#[tauri::command]
async fn remote_status(r: State<'_, remote::RemoteState>) -> Result<remote::RemoteInfo, String> {
    Ok(r.info().await)
}

/// A fresh one-time code as the string for the QR code (valid 5 minutes).
#[tauri::command]
async fn remote_pairing(r: State<'_, remote::RemoteState>, lock: State<'_, lock::Lock>, kind: Option<peer::DeviceKind>) -> Result<remote::PairingInfo, String> {
    let epoch = lock.begin_unlocked()?;
    let code = r.pairing(kind.unwrap_or_default()).await?;
    // Locked while it waited for the network: nobody gets the code, so it only expires.
    lock.still_unlocked(epoch)?;
    lock.owner_is_here();
    Ok(code)
}

/// The computer that asks to work with this one, for the question on the screen.
#[tauri::command]
fn remote_link(r: State<remote::RemoteState>) -> Option<peer::link::View> {
    r.core().link_view(remote::now())
}

/// The person answered it: `rights` is a yes. False: somebody asks no more.
#[tauri::command(async)]
fn remote_link_answer(r: State<remote::RemoteState>, lock: State<lock::Lock>, id: String, rights: Option<phone::Rights>) -> Result<bool, String> {
    unlocked(&lock)?;
    r.core().link_answer(&id, rights, remote::now())
}

#[tauri::command]
fn remote_devices(r: State<remote::RemoteState>) -> Vec<remote::DeviceStatus> {
    r.devices()
}

#[tauri::command]
fn remote_revoke(r: State<remote::RemoteState>, node_id: String) -> Result<bool, String> {
    r.revoke(&node_id)
}

#[tauri::command]
fn remote_set_terminal_access(
    r: State<remote::RemoteState>,
    node_id: String,
    enabled: bool,
) -> Result<bool, String> {
    r.set_terminal_access(&node_id, enabled)
}

/// What a paired phone may do. Only the owner at the computer gives rights.
#[tauri::command]
fn remote_set_rights(
    r: State<remote::RemoteState>,
    lock: State<lock::Lock>,
    node_id: String,
    rights: phone::Rights,
) -> Result<bool, String> {
    unlocked(&lock)?;
    r.set_rights(&node_id, rights)
}

#[tauri::command]
fn remote_settings(r: State<remote::RemoteState>) -> remote::RemoteSettings {
    r.settings()
}

#[tauri::command]
async fn set_remote_settings(
    r: State<'_, remote::RemoteState>,
    lock: State<'_, lock::Lock>,
    settings: remote::RemoteSettings,
) -> Result<(), String> {
    unlocked(&lock)?;
    r.set_settings(settings).await
}


#[tauri::command(async)]
fn remote_push_settings(r: State<remote::RemoteState>, lock: State<lock::Lock>) -> Result<remote_delivery::View, String> {
    unlocked(&lock)?; Ok(r.push().view())
}
#[tauri::command(async)]
fn remote_set_push_settings(r: State<remote::RemoteState>, lock: State<lock::Lock>, settings: remote_delivery::SettingsInput) -> Result<(), String> {
    unlocked(&lock)?; r.push().settings(settings)
}
#[tauri::command(async)]
fn remote_set_push_device(r: State<remote::RemoteState>, lock: State<lock::Lock>, node_id: String, enabled: bool) -> Result<(), String> {
    unlocked(&lock)?; r.set_push_device(&node_id, enabled)
}
#[tauri::command(async)]
fn remote_set_push_channel(r: State<remote::RemoteState>, lock: State<lock::Lock>, channel: remote_delivery::ChannelInput) -> Result<(), String> {
    unlocked(&lock)?; r.push().channel(channel)
}
#[tauri::command(async)]
fn remote_test_push(r: State<remote::RemoteState>, lock: State<lock::Lock>) -> Result<remote_delivery::Delivery, String> {
    unlocked(&lock)?;
    r.test_push(&remote_delivery::HttpSender)
}
#[tauri::command(async)]
fn remote_tailscale_status(lock: State<lock::Lock>) -> Result<remote_hosts::Tailscale, String> {
    unlocked(&lock)?; remote_hosts::tailscale_status()
}
#[tauri::command(async)]
fn remote_add_host(lock: State<lock::Lock>, host: servers::ServerHost) -> Result<servers::ServerInventory, String> {
    unlocked(&lock)?;
    let inv=remote_hosts::upsert(load_servers_inventory()?,host)?;
    servers::save_inventory(&servers_inventory_path(),&inv)?;
    Ok(inv)
}
#[tauri::command(async)]
fn remote_remove_host(lock: State<lock::Lock>, alias: String) -> Result<servers::ServerInventory, String> {
    unlocked(&lock)?; let mut inv=load_servers_inventory()?;
    inv.hosts.retain(|h|h.alias!=alias);
    servers::save_inventory(&servers_inventory_path(),&inv)?;
    Ok(inv)
}
#[tauri::command(async)]
fn remote_test_host(lock: State<lock::Lock>, alias: String) -> Result<remote_hosts::Check, String> {
    unlocked(&lock)?; let inv=load_servers_inventory()?;
    let host=inv.hosts.iter().find(|h|h.alias==alias).ok_or("Nie znaleziono hosta.")?;
    remote_hosts::check(host)
}
#[tauri::command(async)]
fn remote_ssh_command(lock: State<lock::Lock>, alias: String) -> Result<String, String> {
    unlocked(&lock)?; let inv=load_servers_inventory()?;
    let host=inv.hosts.iter().find(|h|h.alias==alias).ok_or("Nie znaleziono hosta.")?;
    remote_hosts::terminal_command(host)
}

// ---- "Dodaj serwer": Desk session server over the owner's own SSH ----
#[derive(Default)]
struct ServeTunnels(std::sync::Mutex<std::collections::HashMap<String, serve::Tunnel>>);
fn serve_store() -> serve::Store {
    serve::Store::new(&env::support_dir())
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ServeProbe { user: String, host: String, port: u16, key_type: String, fingerprint: String }
#[tauri::command(async)]
fn serve_hosts(lock: State<lock::Lock>) -> Result<Vec<serve::HostView>, String> {
    unlocked(&lock)?; Ok(serve_store().view())
}
/// Step 1: read the host key so the owner can compare the fingerprint. Nothing is saved.
#[tauri::command(async)]
fn serve_probe(lock: State<lock::Lock>, target: String) -> Result<ServeProbe, String> {
    unlocked(&lock)?;
    let (user, host, port) = serve::parse_target(&target)?;
    let key = serve::probe(&user, &host, port)?;
    Ok(ServeProbe { user, host, port, key_type: key.key_type, fingerprint: key.fingerprint })
}
/// Step 2: pin the confirmed key, install, start. A key that changed between
/// the two steps, or any failed step, leaves nothing behind.
#[tauri::command(async)]
fn serve_add(lock: State<lock::Lock>, target: String, fingerprint: String) -> Result<Vec<serve::HostView>, String> {
    unlocked(&lock)?;
    let (user, host, port) = serve::parse_target(&target)?;
    let key = serve::probe(&user, &host, port)?;
    if key.fingerprint != fingerprint {
        return Err("HOST_KEY_CHANGED: UWAGA: klucz serwera zmienił się między podglądem a dodaniem. Nic nie zapisano.".into());
    }
    let store = serve_store();
    let alias = format!("{user}@{host}{}", if port == 22 { String::new() } else { format!(":{port}") });
    let entry = serve::ServeHost { alias: alias.clone(), user, host, port, dir: serve::DEFAULT_DIR.into(), key, version: None };
    store.add(&entry)?;
    let done = serve::install(&serve::ssh_transport(&store), &entry, &serve::artifact_dirs());
    match done {
        Ok(i) => { store.set_token(&alias, &i.token, &i.version)?; Ok(store.view()) }
        Err(e) => { let _ = store.forget(&alias); Err(e) }
    }
}
#[tauri::command(async)]
fn serve_update(lock: State<lock::Lock>, alias: String) -> Result<Vec<serve::HostView>, String> {
    unlocked(&lock)?;
    let store = serve_store(); let host = store.host(&alias)?;
    let i = serve::install(&serve::ssh_transport(&store), &host, &serve::artifact_dirs())?;
    store.set_token(&alias, &i.token, &i.version)?;
    Ok(store.view())
}
#[tauri::command(async)]
fn serve_remove(lock: State<lock::Lock>, tunnels: State<ServeTunnels>, alias: String, kill_sessions: bool) -> Result<Vec<serve::HostView>, String> {
    unlocked(&lock)?;
    let store = serve_store(); let host = store.host(&alias)?;
    tunnels.0.lock().map_err(|_| "lock")?.remove(&alias);
    serve::remove(&serve::ssh_transport(&store), &host, kill_sessions)?;
    store.forget(&alias)?;
    Ok(store.view())
}
#[tauri::command(async)]
fn serve_sessions(lock: State<lock::Lock>, alias: String) -> Result<Vec<serve::RemoteSession>, String> {
    unlocked(&lock)?;
    let store = serve_store(); serve::sessions(&serve::ssh_transport(&store), &store.host(&alias)?)
}
#[tauri::command(async)]
fn serve_new_session(lock: State<lock::Lock>, alias: String, name: String, cwd: Option<String>) -> Result<(), String> {
    unlocked(&lock)?;
    let store = serve_store(); serve::new_session(&serve::ssh_transport(&store), &store.host(&alias)?, &name, cwd.as_deref())
}
#[tauri::command(async)]
fn serve_attach_command(lock: State<lock::Lock>, alias: String, session: String) -> Result<String, String> {
    unlocked(&lock)?;
    let store = serve_store(); serve::attach_command(&store.host(&alias)?, &store.known_hosts(), &session)
}
/// Opens a pinned SSH tunnel to the server and the browser page on it.
#[tauri::command(async)]
fn serve_open_web(lock: State<lock::Lock>, tunnels: State<ServeTunnels>, alias: String) -> Result<(), String> {
    unlocked(&lock)?;
    let store = serve_store(); let host = store.host(&alias)?;
    let token = store.token(&alias).ok_or("Brak tokenu serwera. Zaktualizuj serwer.")?;
    let tunnel = serve::open_tunnel(&serve::ssh_transport(&store), &store, &host)?;
    let url = serve::web_url(tunnel.local_port, &token);
    tunnels.0.lock().map_err(|_| "lock")?.insert(alias, tunnel);
    preview::open_external(&url, "auto")
}

#[tauri::command(async)]
fn cloudflared_status(r: State<remote::RemoteState>) -> remote::TunnelStatus {
    r.tunnel_status()
}

#[tauri::command]
fn cloudflared_start(r: State<remote::RemoteState>) -> Result<remote::TunnelStatus, String> {
    r.tunnel_start()
}

#[tauri::command]
fn cloudflared_stop(r: State<remote::RemoteState>) -> remote::TunnelStatus {
    r.tunnel_stop()
}

impl App {
    fn owners(&self) -> std::sync::MutexGuard<'_, tiles::Tiles> {
        self.open_lock.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn terminals(&self) -> Vec<tmux::SessionInfo> {
        accounts::session_accounts(&env::support_dir(), self.sessions.list())
    }

    fn tiles(&self, chats: &chat::Chats) -> Vec<tiles::Tile> {
        let mut tiles = self.owners().list(self.terminals(), &self.hooks.state_dir, chats);
        for tile in &mut tiles {
            if tile.view == tiles::View::Chat && !tile.orphan
                && let Some(id) = chats.session_id(&format!("tile:{}", tile.info.slug))
            {
                tile.session_id = Some(id);
            }
            tile.title = self.said.title(&tile.info.slug);
        }
        tiles
    }

    fn states(&self, chats: &chat::Chats) -> Vec<hooks::SessionState> {
        self.said.with_hooks(state_watch::read_all(&self.hooks.state_dir), |slug| chats.has_tile(slug))
    }
}

/// What the tiles show: a session that works in its chat is not at what its terminal says (terminal_state.rs). Only
/// views, so also while Desk is locked.
#[tauri::command(async)]
fn tile_views(handle: AppHandle, app: State<App>, chats: State<chat::Chats>, views: std::collections::HashMap<String, tiles::View>) {
    app.said.show(views);
    for state in app.said.news(Vec::new(), |slug| chats.has_tile(slug)) {
        let _ = handle.emit("session-state", state);
    }
}

#[tauri::command(async)]
fn list_sessions(app: State<App>, chats: State<chat::Chats>) -> Vec<tiles::Tile> {
    app.tiles(&chats)
}

/// By session that another one opened: when the newest commit was made in its folder (unix seconds). Only times, so
/// also while Desk is locked.
#[tauri::command(async)]
fn child_commits(app: State<App>, chats: State<chat::Chats>) -> std::collections::HashMap<String, u64> {
    app.tiles(&chats).into_iter().filter(|t| t.parent.is_some())
        .filter_map(|t| Some((git::last_commit(Path::new(&t.info.path))?, t.info.slug))).map(|(at, slug)| (slug, at)).collect()
}

/// Closing the main window or choosing Quit from the app menu must ask first
/// whenever sessions will end with Desk (no tmux) and at least one session is open (L-3, M-10), or a file
/// has changes that are not saved (M-42).
pub(crate) fn should_confirm_quit(persistent: bool, live_sessions: usize, unsaved_files: usize) -> bool {
    unsaved_files > 0 || (!persistent && live_sessions > 0)
}

#[cfg(target_os = "macos")]
mod mac_quit;

#[tauri::command]
fn cancel_system_quit(_app: AppHandle) {
    #[cfg(target_os = "macos")]
    mac_quit::resolve(&_app, false);
}

#[tauri::command]
fn system_quit_dialog_shown() {
    #[cfg(target_os = "macos")]
    mac_quit::dialog_shown();
}

fn show_quit_dialog(window: &tauri::Window) {
    show_quit_dialog_for(window, "quit");
}

fn show_quit_dialog_for(window: &tauri::Window, shortcut: &str) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    let _ = window.emit("shortcut", shortcut);
}

/// The ⏻ button or its shortcut (Options), after the page asked: ⌘Q puts a
/// session to sleep and the menu is gone while docked. Not while locked.
#[tauri::command]
fn quit_desk(handle: AppHandle, lock: State<lock::Lock>) -> Result<(), String> {
    if lock.is_locked() {
        return Err(tr!("desk jest zablokowany", "desk is locked").into());
    }
    #[cfg(windows)]
    if let Some(w) = crate::main_window(&handle) {
        window_place::save_now(&w, &window_place::file(&env::support_dir()));
    }
    artifacts::host::quit(&handle);
    Ok(())
}

/// ⌘S: the project's newest Claude conversations and the ones saved under a
/// name (`saved`, their ids), to resume one.
#[tauri::command(async)]
fn recent_conversations(path: String, saved: Vec<String>) -> Vec<conversations::Conversation> {
    conversations::recent(&env::home().join(".claude/projects"), Path::new(&path), 40, &saved)
}

/// `/resume`: every conversation with Claude Code or Codex on this computer. `count` adds
/// the numbers of messages, which takes a few seconds the first time.
#[tauri::command]
async fn session_history(handle: AppHandle, count: bool) -> Result<conversations::history::Listing, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let app = handle.state::<App>();
        let support = env::support_dir();
        let loose = support.join("rozmowa");
        let loose = loose.canonicalize().unwrap_or(loose);
        let mut listing = conversations::history::list(
            &accounts::list(&support, &env::home()), &conversations::history::own(&support), &loose, count,
        );
        let found = &mut listing.sessions;
        // A temporary chat leaves no trace.
        let temporary = temp_chat::list(&support);
        found.retain(|s| !temporary.iter().any(|t| t.cwd == s.path));
        conversations::history::add_leads(found, &conversations::history::keep_leads(&support, &app.hooks.state_dir));
        conversations::history::mark_gone(found, &app.hooks.state_dir);
        for info in app.terminals() {
            if let Some(id) = tiles::terminal_id(&app.hooks.state_dir, &info)
                && let Some(session) = found.iter_mut().find(|s| s.id == id)
            {
                session.tile = Some(info.slug);
            }
        }
        listing
    }).await.map_err(|e| e.to_string())
}

/// The end of one conversation from the history, to show it before its agent runs again.
#[tauri::command]
async fn session_transcript(lock: State<'_, lock::Lock>, agent: String, account: String, id: String) -> Result<Vec<mirror::Past>, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || {
        conversations::history::read(&accounts::list(&env::support_dir(), &env::home()), &agent, &account, &id)
    }).await.map_err(|e| e.to_string())?
}

/// Opens a session that nobody clicked open in this window: one that comes back, or one for a phone, an agent or a
/// workflow. An agent that is missing is never installed for it.
#[allow(clippy::too_many_arguments)]
fn open_session_selected(
    handle: &AppHandle,
    path: String,
    agent: String,
    instance: u32,
    command: Option<String>,
    resume: Option<String>,
    restore: bool,
    account: Option<String>,
    nesting_depth: u32,
    view: tiles::View,
    model: Option<String>,
    effort: Option<String>,
    extra: &[String],
    permission: Option<&str>,
    approve_workflow_report: bool,
    delegated: bool,
    permit: lock::Permit,
) -> Result<String, String> {
    let absent = if restore { agents::Absent::Say } else { agents::Absent::Refuse };
    open_session_or(absent, handle, path, agent, instance, command, resume, restore, account, nesting_depth, view, model, effort, extra, permission, approve_workflow_report, delegated, permit)
}

/// Shared implementation for launching or matching a session (Tauri command + MCP).
/// `absent`: what happens when the agent is not installed. `extra`: arguments Desk itself adds for this one session.
#[allow(clippy::too_many_arguments)]
fn open_session_or(
    absent: agents::Absent,
    handle: &AppHandle,
    path: String,
    agent: String,
    instance: u32,
    command: Option<String>,
    resume: Option<String>,
    restore: bool,
    account: Option<String>,
    nesting_depth: u32,
    _view: tiles::View,
    model:Option<String>,effort:Option<String>,
    extra: &[String],
    permission: Option<&str>,
    approve_workflow_report: bool,
    delegated: bool,
    permit: lock::Permit,
) -> Result<String, String> {
    let lock = handle.state::<lock::Lock>();
    permit.check(&lock)?;
    let path = discovery::strip_verbatim_path_str(&path).to_string();
    let app = handle.state::<App>();
    let dir = Path::new(&path);
    worktree_disk::present(dir)?;
    if !dir.is_dir() {
        return Err(tr!(format!("nie ma już folderu {path}"), format!("folder does not exist: {path}")));
    }
    let saved_layout = layout::load(&app.layout_path);
    // Resolve the effective account (rejecting unknown explicit IDs) before
    // matching existing sessions so account B never reuses account A's login.
    let account = accounts::session_choice(&saved_layout, &path, &agent, instance, account);
    let (effective_account, acct_env) =
        accounts::resolve_env(&env::support_dir(), &env::home(), &agent, account.as_deref())?;
    let account_tag = effective_account.as_deref().unwrap_or_default();
    let mut owners = app.owners();
    let (instance, slug) = if agent == RUN_AGENT {
        // Validate the command first so invalid targets always fail even if an instance exists.
        let command_str = command.as_deref().unwrap_or_default();
        if !project::run_targets(dir)
            .iter()
            .any(|t| t.command == command_str)
        {
            return Err(tr!(
                format!("{path} nie definiuje polecenia „{command_str}”"),
                format!("{path} does not define the command “{command_str}”")
            ));
        }
        // Never reuse an existing run session (that would silently drop the second command).
        let existing = app.sessions.list();
        let chosen = next_free_run_instance(&existing, &saved_layout, &path, instance, |cand| {
            let s = tmux::session_slug_for_account(dir, &agent, cand, effective_account.as_deref());
            app.sessions.has(&s)
        })?;
        let slug = tmux::session_slug_for_account(dir, &agent, chosen, effective_account.as_deref());
        (chosen, slug)
    } else {
        let slug = tmux::session_slug_for_account(dir, &agent, instance, effective_account.as_deref());
        let mut live = app.terminals();
        live.extend(owners.chats.values().map(|t| t.info.clone()));
        if let Some(s) = tmux::existing_session(&live, &path, &agent, instance, &slug, account_tag) {
            return Ok(s.slug.clone());
        }
        (instance, slug)
    };
    // Restore a saved tile's exact conversation, model and effort if retained.
    // With no id, start the ordinary command, not another conversation.
    let saved_snap = restore
        .then(|| handle.try_state::<restore::Saver>().and_then(|s| s.store().load(&slug)))
        .flatten();
    let resume = resume.or_else(|| {
        (restore && agent == "claude")
            .then(|| hooks::last_conversation(&app.hooks.state_dir, &slug))
            .flatten()
    }).or_else(|| saved_snap.as_ref().and_then(|s| s.resume.clone()));
    let model = model
        .or_else(|| saved_snap.as_ref().and_then(|s| s.model.clone()))
        .or_else(|| (restore && agent == "claude").then(|| hooks::last_model(&app.hooks.state_dir, &slug)).flatten());
    let effort = effort.or_else(|| saved_snap.as_ref().and_then(|s| s.effort.clone()));
    let command = if agent == RUN_AGENT {
        // Only a command the project itself defines (see project::run_targets).
        let command = command.unwrap_or_default();
        if !project::run_targets(dir)
            .iter()
            .any(|t| t.command == command)
        {
            return Err(tr!(
                format!("{path} nie definiuje polecenia „{command}”"),
                format!("{path} does not define the command “{command}”")
            ));
        }
        command
    } else if let Some(command) = agents::restore_command(&agent, resume.as_deref())? {
        command
    } else {
        agents::command_for(&agent, &saved_layout.agents)
            .ok_or_else(|| format!("unknown agent: {agent}"))?
    };
    let command=agents::selected_command(&agent,&command,model.as_deref(),effort.as_deref())?;
    agents::refuse_missing(&agent, &command, dir, absent)?;
    if owners.chats.contains_key(&slug) || app.sessions.has(&slug) {
        return Err(format!(
            "tmux session {slug} already belongs to another folder"
        ));
    }
    tiles::checkout::observe(&app.hooks.state_dir, Path::new(&path));
    let info = tmux::SessionInfo {
        slug: slug.clone(), path, agent, instance, account: account_tag.to_string(),
    };
    let chats = handle.state::<chat::Chats>();
    if chats.of_tiles().iter().any(|(tile, _)| *tile == slug) {
        return Err(tr!(
            format!("W sesji {slug} wciąż pracuje agent. Otwórz ją z listy sesji albo zakończ."),
            format!("An agent is still working in session {slug}. Open it from the list of sessions or end it.")
        ));
    }
    if let Some(id) = &resume {
        let tile = chats.tile_of_session(id).or_else(|| {
            let tiles = owners.list(app.terminals(), &app.hooks.state_dir, &chats);
            tiles.into_iter().find(|tile| tile.session_id.as_ref() == Some(id)).map(|tile| tile.info.slug)
        });
        if let Some(slug) = tile {
            return Err(tr!(
                format!("Ta rozmowa jest już otwarta w sesji {slug}."),
                format!("This conversation is already open in session {slug}.")
            ));
        }
        if chats.owns_session(id) {
            return Err(tr!("Ta rozmowa jest już otwarta.", "This conversation is already open.").into());
        }
    }
    permit.check(&lock)?;
    // A slug is used again: what ran under it before had a parent, this one does not.
    if !restore {
        conversations::history::keep_leads(&env::support_dir(), &app.hooks.state_dir);
        conversations::history::slug_reused(&env::support_dir(), &slug);
        tiles::remember_parent(&app.hooks.state_dir, &slug, None)?;
        tiles::forget_children(&app.hooks.state_dir, &slug)?;
        tiles::begins(&app.hooks.state_dir, &slug, resume.as_deref())?;
    }
    owners.open(info.clone(), tiles::View::Term, resume.clone(), || {
        if matches!(info.agent.as_str(), "claude" | "codex" | "gemini" | "opencode") {
            tiles::remember(&app.hooks.state_dir, &slug, resume.as_deref())?;
        }
        let runtime = env::runtime_dir(&env::support_dir());
        brake::hook::set_alone(&runtime, &slug, false);
        brake::hook::remember(&runtime, &[PathBuf::from(&info.path)]);
        start_terminal(handle, &app, &info, command, extra, &acct_env, nesting_depth, permission.unwrap_or_else(|| saved_layout.perm_for(&info.agent)), approve_workflow_report, delegated, permit, absent)
    })?;
    drop(owners);
    if let Some(saver) = handle.try_state::<restore::Saver>() {
        saver.remember_selection(&slug, model, effort);
    }
    // Persist the session snapshot immediately so even a crash before the 20s tick restores it (also without tmux).
    save_restore_snapshots(handle, false);
    // The window remembers by slug what the person hid, named or muted; a conversation that goes on keeps it.
    if !restore && resume.is_none() {
        let _ = handle.emit_to("main", chat_mcp::OPENED_EVENT, serde_json::json!({ "slug": slug, "path": info.path }));
    }
    Ok(slug)
}

#[allow(clippy::too_many_arguments)]
fn start_terminal(
    handle: &AppHandle,
    app: &App,
    info: &tmux::SessionInfo,
    mut command: String,
    extra: &[String],
    acct_env: &[(String, String)],
    nesting_depth: u32,
    perm_default: &str,
    approve_workflow_report: bool,
    // Its work comes from another session or a workflow. One that starts again is known by its parent.
    delegated: bool,
    permit: lock::Permit,
    absent: agents::Absent,
) -> Result<(), String> {
    let tmux::SessionInfo { slug, path, agent, instance, account } = info;
    let account_tag = account.as_str();
    let dir = Path::new(path);
    if agent == "codex" {
        // Fresh interactive threads choose their own ids. Record the id
        // reported by this terminal, even after the user runs /new.
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let notify = format!("notify={}", serde_json::json!([exe, "--desk-thread"]));
        let arg = if cfg!(windows) { agents::ps_quote(&notify) } else { tmux::shell_quote(&notify) };
        command.push_str(&format!(" -c {arg}"));
    } else if agent == "gemini" && command == "gemini" {
        let id = tiles::new_session_id();
        tiles::remember(&app.hooks.state_dir, slug, Some(&id))?;
        command.push_str(&format!(" --session-id {id}"));
    }
    // Desk's default permission mode (Options), as each agent's own flags and environment (agent catalog).
    let (with_flags, permission_env) = agents::with_permission(agent, &command, perm_default);
    // After the permissions: a word of a task must not pass for a permission flag that the owner wrote.
    command = agents::with_arguments(with_flags, extra);
    let run_token = shells::new_run_token();
    let env = [
        ("DESK_SLUG", slug.clone()),
        (shells::RUN_MARK, run_token.clone()),
        ("DESK_STATE_DIR", app.hooks.state_dir.display().to_string()),
        // desk's --settings replaces the status line; the wrapper runs this one.
        (
            "DESK_STATUSLINE",
            usage::user_statusline(&env::home()).unwrap_or_default(),
        ),
        (
            "DESK_PROMPT_EDITOR",
            app.prompt_editor.as_ref().map(|p| p.display().to_string()).unwrap_or_default(),
        ),
        ("DESK_ACCOUNT", account_tag.to_string()),
    ];
    let mut env: Vec<(&str, String)> = env.into();
    env.extend(acct_env.iter().map(|(k, v)| (k.as_str(), v.clone())));
    env.extend(permission_env.iter().map(|(k, v)| (k.as_str(), v.clone())));
    let smooth = layout::load(&app.layout_path).smooth;
    if let Some(pair) = heavy::vitest_env(&smooth, &env) {
        env.push(pair);
    }
    env.extend(heavy::shims::env_for_agent(&env::support_dir(), &smooth, agent, false, &env, true));
    permit.check(&handle.state::<lock::Lock>())?;

    let mcp_reg = handle.try_state::<mcp::AppMcp>().and_then(|mcp| {
        let support = env::support_dir();
        let home = env::home();
        // Keep the previous browser sharing scope: built-in and the explicitly
        // chosen default account, not every additional account on this machine.
        let browser_servers = if mcp::REGISTERED_AGENTS.contains(&agent.as_str())
            && (account_tag == format!("{agent}-default") || accounts::list(&support, &home).iter()
                .any(|a| a.agent == *agent && a.id == account_tag && a.is_default))
        {
            agent_browser::tile_mcp_specs(&support)
        } else {
            Vec::new()
        };
        match mcp.0.register_tile_session_with_options(&slug, &agent, &path, &home, &acct_env, &browser_servers, nesting_depth, approve_workflow_report) {
            Ok(reg) => reg,
            Err(e) => {
                eprintln!("mcp: failed to register session {slug} ({agent}): {e}");
                None
            }
        }
    });
    let claude_mcp_cfg = mcp_reg.as_ref().and_then(|r| r.claude_config.as_deref());
    let mut command = agents::with_arguments(command, &artifacts::host::prepare(handle, agent, dir));
    if let Some(reg) = &mcp_reg {
        env.extend(reg.env.iter().map(|(k, v)| (*k, v.clone())));
        for arg in &reg.args {
            command.push(' ');
            command.push_str(&if cfg!(windows) { agents::ps_quote(arg) } else { tmux::shell_quote(arg) });
        }
    }

    let delegated = delegated || tiles::parent_of(&app.hooks.state_dir, slug).is_some();
    let settings = hooks::settings_for(app.hooks.settings.clone(), delegated, &smooth);
    if let Err(e) = app.sessions.start(
        slug,
        dir,
        agent,
        &command,
        &settings,
        claude_mcp_cfg,
        &env,
        *instance,
        account_tag,
        absent,
    ) {
        if let Some(mcp) = handle.try_state::<mcp::AppMcp>() {
            mcp.0.unregister_session(slug);
        }
        return Err(e);
    }
    shells::here().session_started(slug, run_token);
    shells::here().look_soon();
    Ok(())
}

#[tauri::command(async)]
fn set_tile_view(handle: AppHandle, slug: String, view: tiles::View) -> Result<(), String> {
    let lock = handle.state::<lock::Lock>();
    let app = handle.state::<App>();
    let mut owners = app.owners();
    unlocked(&lock)?;
    let state = &app.hooks.state_dir;
    if owners.chats.contains_key(&slug) {
        if view == tiles::View::Chat { return Ok(()); }
        if app.sessions.has(&slug) { return Err("Terminal already running".into()); }
        let chats = handle.state::<chat::Chats>();
        owners.to_terminal(&slug, &chats, state, |info, command| {
            let account = (!info.account.is_empty()).then_some(info.account.as_str());
            let env = accounts::env_for(&env::support_dir(), &env::home(), &info.agent, account)?;
            let saved_layout = layout::load(&app.layout_path);
            start_terminal(&handle, &app, info, command.into(), &[], &env, 0, saved_layout.perm_for(&info.agent), false, false, lock::Permit::Unlocked, agents::Absent::Say)
        })
    } else {
        let info = app.terminals().into_iter().find(|s| s.slug == slug).ok_or("No such tile")?;
        // For mirrors the PTY stays live and the frontend chooses the view.
        if view == tiles::View::Term || matches!(info.agent.as_str(), "claude" | "codex" | "gemini" | "agy" | "antigravity") {
            return Ok(());
        }
        owners.to_chat(info, state, || {
            app.sessions.stop_for_chat(&slug)?;
            if let Some(mcp) = handle.try_state::<mcp::AppMcp>() {
                mcp.0.unregister_session(&slug);
            }
            Ok(())
        })
    }
}

/// The limits of the account a cloud task uses.
fn cloud_limits(handle: &AppHandle, service: cloud::Service, account: Option<&str>) -> Vec<usage::Window> {
    let state_dir = &handle.state::<App>().hooks.state_dir;
    let readings = accounts::usage(&env::support_dir(), &env::home(), state_dir, &[service.usage_agent().to_string()]);
    cloud::windows_for(&readings, service, account)
}

fn cloud_verdict(handle: &AppHandle, wish: cloud::Wish, path: &Path, service: cloud::Service, needs_computer: bool, windows: &[usage::Window]) -> cloud::Assessment {
    let (app, chats) = (handle.state::<App>(), handle.state::<chat::Chats>());
    let work = handle.state::<thermal::Guard>().work_view(true, handle.state::<cpu::Monitor>().busy(), || work_roots(&app, &chats));
    handle.state::<AppCloud>().0.assess_for(wish, path, service, needs_computer, &work, windows)
}

/// Starts the session in the cloud when that is its place. None: it opens here.
fn open_in_cloud(handle: &AppHandle, wish: Option<cloud::Wish>, agent: &str, ask: cloud::runs::Ask) -> Result<Option<String>, String> {
    let Some(wish) = wish.filter(|w| *w != cloud::Wish::Here) else { return Ok(None) };
    let cloud = handle.state::<AppCloud>();
    let service = cloud::Service::from_agent(agent);
    // Nobody is there to say what to do, so by itself Desk sends only a session that has a task.
    if wish == cloud::Wish::Auto && (service.is_none_or(|s| !cloud.0.available().contains(&s)) || ask.task.trim().is_empty()) {
        return Ok(None);
    }
    let service = service.ok_or_else(|| tr!("Ten agent nie pracuje w chmurze", "This agent does not work in the cloud"))?;
    let windows = cloud_limits(handle, service, ask.account.as_deref());
    let verdict = cloud_verdict(handle, wish, &ask.folder, service, false, &windows);
    if verdict.refused {
        return Err(cloud::refusal_message(verdict.why));
    }
    if verdict.place != Some(cloud::Place::Cloud) {
        return Ok(None);
    }
    cloud.0.start_run(&verdict, ask, &windows).map(|run| Some(run.slug))
}

/// Owner-only: hands an existing open session over to a Manager in the same project.
/// Never raises the session's permissions to YOLO; counts toward the 12-session limit;
/// marks `adopted = true` so the Manager cannot close it or remove its worktree without asking.
#[tauri::command]
fn adopt_session_to_manager(
    app_handle: AppHandle,
    lock: State<'_, lock::Lock>,
    app: State<'_, App>,
    chats: State<'_, chat::Chats>,
    ledger: State<'_, manager_ledger::AppLedger>,
    session_slug: String,
    manager_slug: String,
    summary: Option<String>,
) -> Result<manager_ledger::LedgerView, String> {
    if lock.is_locked() {
        return Err("Desk jest zablokowany.".into());
    }
    if session_slug.trim().is_empty() || manager_slug.trim().is_empty() || session_slug == manager_slug {
        return Err("Nieprawidłowa sesja lub Kierownik.".into());
    }
    let tiles = app.tiles(&chats);
    let sess = tiles.iter().find(|t| t.info.slug == session_slug).ok_or_else(|| "Nie znaleziono otwartej sesji.".to_string())?;
    let mgr = tiles.iter().find(|t| t.info.slug == manager_slug).ok_or_else(|| "Nie znaleziono sesji Kierownika.".to_string())?;
    if !orchestrator::same_project(Path::new(&mgr.info.path), Path::new(&sess.info.path)) {
        return Err("Można oddać tylko sesję z tego samego projektu co Kierownik.".into());
    }
    let open_count = tiles
        .iter()
        .filter(|t| tiles::parent_of(&app.hooks.state_dir, &t.info.slug).as_deref() == Some(manager_slug.as_str()))
        .count();
    if open_count >= manager_ledger::MAX_OPEN_SESSIONS {
        return Err(format!(
            "Kierownik ma już {} otwartych sesji (limit {}).",
            open_count,
            manager_ledger::MAX_OPEN_SESSIONS
        ));
    }
    tiles::remember_parent(&app.hooks.state_dir, &session_slug, Some(&manager_slug))?;
    let project_root = project_memory::project_of(Path::new(&mgr.info.path)).unwrap_or_else(|| mgr.info.path.clone());
    let title = sess.title.clone().unwrap_or_else(|| sess.info.slug.clone());
    let short = summary.unwrap_or_default();
    ledger.0.record_open(
        &manager_slug,
        &project_root,
        &session_slug,
        &title,
        "",
        &sess.info.agent,
        "",
        true,
        &short,
    )?;
    let _ = app_handle.emit(manager_ledger::EVENT, ());
    ledger.0.view(&manager_slug)
}

/// Owner-only: detaches a previously handed-over session from a Manager.
#[tauri::command]
fn detach_session_from_manager(
    app_handle: AppHandle,
    lock: State<'_, lock::Lock>,
    app: State<'_, App>,
    ledger: State<'_, manager_ledger::AppLedger>,
    session_slug: String,
    manager_slug: String,
) -> Result<manager_ledger::LedgerView, String> {
    if lock.is_locked() {
        return Err("Desk jest zablokowany.".into());
    }
    tiles::remember_parent(&app.hooks.state_dir, &session_slug, None)?;
    ledger.0.detach(&manager_slug, &session_slug)?;
    let _ = app_handle.emit(manager_ledger::EVENT, ());
    ledger.0.view(&manager_slug)
}

/// Launch the terminal shared by both tile views. `task`: what the agent gets as its first message. `install`: a person
/// opened it here and sees its terminal, so an agent that is missing may be installed in it.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn open_session(
    handle: AppHandle,
    lock: State<lock::Lock>,
    path: String,
    agent: String,
    instance: u32,
    command: Option<String>,
    resume: Option<String>,
    restore: bool,
    account: Option<String>,
    view: Option<tiles::View>,
    model:Option<String>,effort:Option<String>,
    place: Option<cloud::Wish>,
    task: Option<String>,
    branch: Option<String>,
    install: Option<bool>,
) -> Result<String, String> {
    unlocked(&lock)?;
    let path = discovery::strip_verbatim_path_str(&path).to_string();
    let task = task.filter(|t| !t.trim().is_empty());
    let ask = cloud::runs::Ask {
        folder: PathBuf::from(&path),
        task: task.clone().unwrap_or_default(),
        model: model.clone(),
        effort: effort.clone(),
        account: account.clone(),
        branch_hint: branch,
    };
    if let Some(slug) = open_in_cloud(&handle, place, &agent, ask)? {
        return Ok(slug);
    }
    let absent = agents::Absent::when_opened(install == Some(true), restore, task.is_some());
    let first = task.map(|t| agents::prompt_args(&agent, t)).transpose()?.unwrap_or_default();
    open_session_or(absent, &handle,path, agent, instance, command, resume, restore, account, 0, view.unwrap_or(tiles::View::Term), model, effort, &first, None, false, false, lock::Permit::Unlocked)
}

/// Opens a session the person closed, as it was: `resume` is the conversation of its terminal, `depth` its place in
/// the tree, `born` when it began. Its number in the project may be taken by a new session, and then it gets the next
/// free one.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn reopen_session(
    handle: AppHandle,
    lock: State<lock::Lock>,
    slug: String,
    born: Option<i64>,
    path: String,
    agent: String,
    instance: u32,
    account: Option<String>,
    command: Option<String>,
    resume: Option<String>,
    depth: u32,
) -> Result<String, String> {
    unlocked(&lock)?;
    let path = discovery::strip_verbatim_path_str(&path).to_string();
    let app = handle.state::<App>();
    let account = account.filter(|a| !a.is_empty());
    let own = |a: Option<&str>| a.filter(|a| !a.is_empty() && *a != format!("{agent}-default")).map(str::to_string);
    let tiles = app.tiles(&handle.state::<chat::Chats>());
    let saved = layout::load(&app.layout_path);
    let taken = |n: u32| saved.sleeps(&path, &agent, n) || tiles.iter().any(|t| {
        t.info.path == path && t.info.agent == agent && t.info.instance == n && own(Some(&t.info.account)) == own(account.as_deref())
    });
    let free = (instance..=instance.saturating_add(64)).find(|n| !taken(*n))
        .ok_or_else(|| tr!("W projekcie jest za dużo sesji.", "The project has too many sessions.").to_string())?;
    // An agent that was opened and never written to has no conversation to go back to.
    let accounts = accounts::list(&env::support_dir(), &env::home());
    let resume = resume.filter(|id| conversations::history::exists(&accounts, &agent, id));
    let opened = open_session_selected(
        &handle, path, agent.clone(), free, command, resume, true, account.clone(), depth, tiles::View::Term, None, None, &[], None, false, false, lock::Permit::Unlocked,
    )?;
    let _owners = app.owners();
    tiles::goes_on(&app.hooks.state_dir, &opened, &slug, born)?;
    Ok(opened)
}

/// Puts a session that was opened again back under the one that gave it its work, if that one is still the same.
#[tauri::command(async)]
fn place_session(app: State<App>, lock: State<lock::Lock>, slug: String, parent: Option<String>, parent_born: Option<i64>, depth: u32) -> Result<(), String> {
    unlocked(&lock)?;
    let _owners = app.owners();
    tiles::place(&app.hooks.state_dir, &slug, parent.as_deref().map(|parent| (parent, parent_born)), depth)
}

/// The open session that holds this conversation, in its chat or its terminal.
#[tauri::command(async)]
fn conversation_tile(app: State<App>, chats: State<chat::Chats>, id: String) -> Option<String> {
    chats.tile_of_session(&id).or_else(|| {
        app.tiles(&chats).into_iter().find(|tile| tile.session_id.as_ref() == Some(&id)).map(|tile| tile.info.slug)
    })
}

/// The conversation of each tile's chat, by slug: also of one still in its first answer, which the window does not know yet.
#[tauri::command(async)]
fn tile_conversations(chats: State<chat::Chats>) -> std::collections::HashMap<String, String> {
    chats.tile_conversations()
}

/// The server of the VPN config saved for prompt rewriting (never the key).
#[tauri::command]
fn prompt_ai_vpn(app: State<App>) -> Option<String> {
    prompt_ai::vpn_endpoint(&app.layout_path)
}

/// Saves (or with "" removes) the WireGuard config pasted in Options.
#[tauri::command]
fn set_prompt_ai_vpn(app: State<App>, conf: String) -> Result<Option<String>, String> {
    prompt_ai::save_vpn(&app.layout_path, &conf)
}

#[tauri::command(async)]
fn claude_discover_all(extra_projects: Vec<String>) -> claude_import::ClaudeImportSummary {
    let home = env::home();
    let mut paths = extra_projects.clone();
    let opts = discovery::DiscoverOptions {
        claude_projects_dir: home.join(".claude").join("projects"),
        max_depth: 3,
        extra: extra_projects.into_iter().map(PathBuf::from).collect(),
        home: home.clone(),
    };
    let discovered = discovery::discover(&opts);
    for p in discovered {
        if !paths.contains(&p.path) {
            paths.push(p.path);
        }
    }
    claude_import::discover_all(&home, &paths)
}

#[tauri::command(async)]
fn list_agents(app: State<App>) -> Vec<agents::AgentInfo> {
    agents::list_available(&layout::load(&app.layout_path).agents)
}

#[tauri::command(async)]
fn create_project(parent: String, name: String, git: bool) -> Result<String, String> {
    new_project::create(Path::new(&parent), &name, git).map(|p| p.display().to_string())
}

#[tauri::command]
async fn github_repos() -> Result<Vec<github::Repo>, String> {
    tauri::async_runtime::spawn_blocking(github::repos)
        .await
        .map_err(|e| e.to_string())?
}

/// The folder a new project of this name would collide with, to open it instead.
#[tauri::command(async)]
fn existing_project(parent: String, name: String) -> Option<String> {
    new_project::existing(Path::new(&parent), &name).map(|p| p.display().to_string())
}

#[tauri::command]
async fn clone_project(parent: String, name: String, repo: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        github::clone(Path::new(&parent), &name, &repo).map(|p| p.display().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
fn kill_session(
    handle: AppHandle,
    app: State<App>,
    lock: State<lock::Lock>,
    slug: String,
) -> Result<(), String> {
    unlocked(&lock)?;
    close_tile_session(&handle, &app, slug)
}

/// The folder of an open tile.
fn tile_path(handle: &AppHandle, slug: &str) -> Option<PathBuf> {
    let tiles = handle.state::<App>().tiles(&handle.state::<chat::Chats>());
    tiles.into_iter().find(|t| t.info.slug == slug).map(|t| t.info.path.into())
}

/// The folder of a session that the tile `parent` gave work to and that is still open.
fn own_child(handle: &AppHandle, parent: &str, slug: &str) -> Result<PathBuf, String> {
    if tiles::parent_of(&handle.state::<App>().hooks.state_dir, slug).as_deref() != Some(parent) {
        return Err(tr!("tak można użyć tylko sesji, którą ta rozmowa otworzyła z zadaniem", "only a session you opened with a task can be used this way").into());
    }
    tile_path(handle, slug).ok_or_else(|| tr!("nie ma takiej sesji, została zamknięta", "there is no such session, it was closed").into())
}

/// The account of work that the tile `lead` gives away in this folder, by agent, and whose choice it is.
fn accounts_for_task(handle: &AppHandle, lead: Option<&str>, project_path: &str) -> impl Fn(&str) -> Option<(String, accounts::Whose)> {
    let app = handle.state::<App>();
    // The person may have moved the chat of the lead to another account or agent than its tile was opened with.
    let lead = lead.and_then(|slug| {
        phone_host::chat_agent(handle, slug).and_then(|(agent, account)| Some((agent, account?))).or_else(|| {
            let tiles = app.tiles(&handle.state::<chat::Chats>());
            tiles.into_iter().find(|t| t.info.slug == slug).map(|t| (t.info.agent, t.info.account))
        })
    });
    let (layout, all, path) = (layout::load(&app.layout_path), accounts::list(&env::support_dir(), &env::home()), project_path.to_string());
    move |agent| {
        let real = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.into());
        accounts::delegated_choice(
            &layout, &all, &path, agent, lead.as_ref().map(|(agent, account)| (agent.as_str(), account.as_str())),
            |project, dir| orchestrator::verify_worktree_link(&real(project), &real(dir)).is_ok(),
        )
    }
}

/// The worktree of `create_worktree`. One that was there already may belong to a workflow, so only a new one is written
/// down as made for a session.
pub(crate) fn make_session_worktree(handle: &AppHandle, project: &Path, group: &str, name: &str) -> Result<PathBuf, String> {
    let fresh = orchestrator::worktree_folder(project, group, name).is_ok_and(|path| !path.exists());
    let path = orchestrator::create_worktree(project, group, name)?;
    if fresh {
        tiles::checkout::made(&handle.state::<App>().hooks.state_dir, &path);
    }
    Ok(path)
}

/// Where a session or a program works or will go on: a worktree in use must not be removed.
fn folders_in_use(handle: &AppHandle) -> Result<Vec<PathBuf>, String> {
    let app = handle.state::<App>();
    let (_, layout_path, workflows) = call_project_sources(handle);
    let mut used: Vec<PathBuf> = app.tiles(&handle.state::<chat::Chats>()).into_iter().map(|t| t.info.path.into()).collect();
    used.extend(layout::load(&layout_path).slept.into_iter().map(|s| PathBuf::from(s.path)));
    used.extend(workflows.into_iter().map(PathBuf::from));
    if let Some(saver) = handle.try_state::<restore::Saver>() {
        used.extend(saver.store().load_all().into_iter().map(|s| PathBuf::from(s.path)));
    }
    if let Some(bots) = handle.try_state::<automations::AppAutomations>() {
        used.extend(bots.0.list().into_iter().map(|b| PathBuf::from(b.spec.project_path)));
    }
    // Windows does not tell, and there it keeps a folder in use by itself.
    if !cfg!(windows) {
        let programs = worktree_disk::moving::working_folders();
        // Desk itself is always among them.
        if programs.is_empty() {
            return Err(tr!("nie udało się sprawdzić, czy pracuje w nim jakiś program", "Desk could not check whether a program works in it").into());
        }
        used.extend(programs);
    }
    Ok(used)
}

/// Closes a session a lead delegated to, once nothing of its work can be lost, and removes the worktree it had.
fn close_child(handle: &AppHandle, parent: &str, slug: &str) -> Result<tiles::leftover::Folder, String> {
    let app = handle.state::<App>();
    let child = own_child(handle, parent, slug)?;
    let lead = tile_path(handle, parent).ok_or_else(|| tr!("nie ma już sesji prowadzącej", "the leading session is gone"))?;
    if tiles::checkout::missing(&child)? {
        tiles::checkout::check(&app.hooks.state_dir, &child, Some(&lead))?;
    } else {
        tiles::work_taken_over(&child, &lead)?;
    }
    let chats = handle.state::<chat::Chats>();
    let working = app.states(&chats).iter().any(|s| s.slug == slug && matches!(s.state, hooks::State::Working | hooks::State::Waiting))
        || [format!("{}{slug}", chat::TILE_CHAT), format!("tile:{slug}")].iter().any(|id| chats.has_running_turn(id));
    tiles::checkout::idle(working, worktree_disk::holds(slug, Some(&child)))?;
    close_outside_window(handle, slug)?;
    tiles::remember_parent(&app.hooks.state_dir, slug, None)?;
    // The session is closed whatever becomes of its folder.
    let kept = tiles::leftover::clear(&app.hooks.state_dir, &lead, &child, || folders_in_use(handle), tiles::leftover::PATIENCE).err();
    if kept.is_none() {
        let _ = handle.emit_to("main", chat_mcp::PROJECTS_EVENT, lead.display().to_string());
    }
    Ok(tiles::leftover::Folder { path: child, kept })
}

/// Closes a session for an agent or the phone. The window keeps the tabs that open with Desk, so it hears which one is gone.
fn close_outside_window(handle: &AppHandle, slug: &str) -> Result<(), String> {
    let app = handle.state::<App>();
    let tile = app.tiles(&handle.state::<chat::Chats>()).into_iter().find(|t| t.info.slug == slug);
    close_tile_session(handle, &app, slug.to_string())?;
    if let Some(tile) = tile {
        let _ = handle.emit_to("main", chat_mcp::CLOSED_EVENT, tile.info);
    }
    Ok(())
}

/// The person may close any session: its commits stay on their branch. What an agent may close is up to `close_child`.
fn close_tile_session(handle: &AppHandle, app: &App, slug: String) -> Result<(), String> {
    if let Some(tile) = app.tiles(&handle.state::<chat::Chats>()).into_iter().find(|t| t.info.slug == slug) {
        // A terminal, unlike a Desk chat, may not have registered its transcript yet.
        if let Some(id) = tile.session_id {
            let _ = conversations::history::remember(&env::support_dir(), &id, &format!("tile:{slug}"));
        }
    }
    // Whose session it was is known now; its next one under this slug is another.
    conversations::history::keep_leads(&env::support_dir(), &app.hooks.state_dir);
    // Persistent mode first: the end of the closing turn must not start another round.
    let chats = handle.state::<chat::Chats>();
    for id in [format!("{}{slug}", chat::TILE_CHAT), format!("tile:{slug}")] {
        persistent_tools::chat_closed(handle, &id);
    }
    let had_chat_tile = {
        let mut owners = app.owners();
        owners.seen.remove(&slug);
        owners.chats.remove(&slug).is_some()
    };
    // The chat has an agent of its own beside the terminal. The window closes it too, but only one it knows of.
    let ended = chats.close_tile(&slug);
    if had_chat_tile {
        chats.close(&format!("tile:{slug}"));
    } else if !ended || app.sessions.has(&slug) {
        app.sessions.kill(&slug)?;
    }
    let _ = tiles::remember(&app.hooks.state_dir, &slug, None);
    // Closed by the human: never restored after a restart.
    if let Some(saver) = handle.try_state::<restore::Saver>() {
        saver.forget(&slug);
    }
    if let Some(mcp) = handle.try_state::<mcp::AppMcp>() {
        mcp.0.unregister_session(&slug);
        for id in [format!("{}{slug}", chat::TILE_CHAT), format!("tile:{slug}")] {
            mcp.0.manager_chat(&id, false);
        }
    }
    let _ = std::fs::remove_file(app.hooks.state_dir.join(format!("{slug}.json")));
    let _ = std::fs::remove_file(app.hooks.state_dir.join(format!("{slug}.turn")));
    conflicts::session_closed(Some(handle), &env::runtime_dir(&env::support_dir()), &slug);
    browser_tool::session_closed(handle, &slug);
    Ok(())
}

/// Save the screen and exact conversation of every live session (tmux and native without tmux).
fn save_restore_snapshots_for(app: &App, saver: &restore::Saver, prune: bool) {
    let live = accounts::session_accounts(&env::support_dir(), app.sessions.list());
    let selection = |s: &tmux::SessionInfo| {
        let (mut model, effort) = saver.selection(&s.slug);
        if s.agent == "claude"
            && let Some(live_model) = hooks::last_model(&app.hooks.state_dir, &s.slug)
        {
            model = Some(live_model);
        }
        (model, effort)
    };
    match &app.sessions {
        backend::Backend::Tmux { tmux, .. } => {
            // Single tmux query for pane activity so idle sessions skip per-pane capture-pane & SSD writes.
            let activities: std::collections::HashMap<String, i64> =
                tmux.shown().into_iter().map(|p| (p.slug, p.active)).collect();
            saver.tick_with_metadata(
                &live,
                restore::now(),
                prune,
                |s| activities.get(&s.slug).copied(),
                |s| tmux.capture(&s.slug, restore::SCREEN_LINES).ok(),
                |s| match s.agent.as_str() {
                    "claude" => hooks::last_conversation(&app.hooks.state_dir, &s.slug),
                    "codex" => restore::codex_thread(&restore::open_files(tmux.pane_pid(&s.slug)?)),
                    _ => None,
                },
                selection,
            );
        }
        backend::Backend::Native { native, .. } => {
            let upgraded = app.sessions.active_tmux();
            let activities: std::collections::HashMap<String, i64> = upgraded
                .as_ref()
                .map(|t| t.shown().into_iter().map(|p| (p.slug, p.active)).collect())
                .unwrap_or_default();
            let pids: std::collections::HashMap<String, u32> = native.pids().into_iter().collect();
            saver.tick_with_metadata(
                &live,
                restore::now(),
                prune,
                |s| (!native.has(&s.slug)).then(|| activities.get(&s.slug).copied()).flatten(),
                |s| {
                    if native.has(&s.slug) {
                        native.capture_restore(&s.slug).ok().map(|r| r.ansi)
                    } else {
                        upgraded.as_ref().and_then(|t| t.capture(&s.slug, restore::SCREEN_LINES).ok())
                    }
                },
                |s| match s.agent.as_str() {
                    "claude" => hooks::last_conversation(&app.hooks.state_dir, &s.slug),
                    "codex" => {
                        let pid = if native.has(&s.slug) {
                            pids.get(&s.slug).copied()
                        } else {
                            upgraded.as_ref().and_then(|t| t.pane_pid(&s.slug))
                        };
                        restore::codex_thread(&restore::open_files(pid?))
                    }
                    _ => None,
                },
                selection,
            );
        }
    }
}

/// Save the screen and exact conversation of every live session.
fn save_restore_snapshots(handle: &AppHandle, prune: bool) {
    let (Some(app), Some(saver)) = (handle.try_state::<App>(), handle.try_state::<restore::Saver>()) else {
        return;
    };
    save_restore_snapshots_for(&app, &saver, prune);
}

/// Saved sessions a restart took, waiting paused until the human resumes them.
#[tauri::command(async)]
fn restore_pending(app: State<App>, saver: State<restore::Saver>) -> Vec<restore::Pending> {
    let live = accounts::session_accounts(&env::support_dir(), app.sessions.list());
    restore::pending(&saver.store().load_all(), &live)
}

/// The saved screen and scrollback of one paused session.
#[tauri::command(async)]
fn restore_screen(saver: State<restore::Saver>, slug: String) -> Option<String> {
    saver.store().load(&slug).map(|s| s.screen)
}

/// "Wznów": start the saved agent again in its folder, on its exact saved
/// conversation. A session already live for it is reattached, not duplicated.
#[tauri::command(async)]
fn restore_resume(handle: AppHandle, slug: String) -> Result<String, String> {
    let saver = handle.state::<restore::Saver>();
    let snap = saver.store().load(&slug).ok_or_else(|| format!("no saved session {slug}"))?;
    let account = (!snap.account.is_empty()).then(|| snap.account.clone());
    // The same session goes on, so it keeps its place in the tree, model, effort and conversation.
    let opened = open_session_selected(
        &handle,
        snap.path,
        snap.agent,
        snap.instance,
        None,
        snap.resume,
        true,
        account,
        0,
        tiles::View::Term,
        snap.model,
        snap.effort,
        &[],
        None,
        false,
        handle.try_state::<flow::host::AppFlows>().is_some_and(|f| f.0.is_swarm_session(&slug)),
        lock::Permit::Unlocked,
    )?;
    if opened != slug {
        saver.forget(&slug);
    }
    save_restore_snapshots(&handle, false);
    Ok(opened)
}

/// Drop a paused session the human does not want back. One that runs again by now keeps its record.
#[tauri::command(async)]
fn restore_discard(app: State<App>, saver: State<restore::Saver>, slug: String) {
    if !app.sessions.has(&slug) {
        saver.forget(&slug);
    }
}

/// Starts a program, so not on the main thread.
#[tauri::command(async)]
fn pty_attach(
    handle: AppHandle,
    app: State<App>,
    slug: String,
    cols: u16,
    rows: u16,
    on_data: Channel<Response>,
) -> Result<u32, String> {
    app.sessions.attach(handle, &slug, cols, rows, on_data)
}

#[tauri::command(async)]
fn pty_capture_restore(app: State<App>, slug: String) -> Result<tmux::PaneRestore, String> {
    app.sessions.capture_restore(&slug)
}

#[tauri::command(async)]
fn pty_write(
    app: State<App>,
    lock: State<lock::Lock>,
    id: u32,
    data: String,
) -> Result<(), String> {
    if lock.is_locked() {
        return Err(tr!("desk jest zablokowany", "desk is locked").into());
    }
    app.sessions.write(id, data.as_bytes())
}

#[cfg_attr(windows, tauri::command(async))]
#[cfg_attr(not(windows), tauri::command)]
fn lock_desk(handle: AppHandle, lock: State<lock::Lock>) -> Result<(), String> {
    lock.lock(&handle)?;
    stage::refresh(&handle);
    if handle.try_state::<computer::Controller>().is_some_and(|c| c.status().enabled) {
        computer::computer_pause(handle.clone());
    }
    #[cfg(feature = "voice")]
    voice::cancel(&handle);
    Ok(())
}

/// Shows the system's dialog (Touch ID, Windows Hello) or checks the typed
/// password (Linux), so it runs off the main thread.
#[tauri::command(async)]
fn unlock_desk(
    handle: AppHandle,
    lock: State<lock::Lock>,
    password: Option<String>,
) -> Result<(), String> {
    lock.unlock(&handle, password.as_deref())
}

/// Show a link in the side panel; returns what the address bar shows.
#[tauri::command(async)]
fn open_preview(handle: AppHandle, url: String) -> Result<String, String> {
    preview::open(&handle, &url)
}

#[tauri::command]
fn preview_visible(handle: AppHandle, visible: bool) {
    preview::set_visible(&handle, visible);
}

#[tauri::command]
fn preview_close(handle: AppHandle) {
    preview::close(&handle);
}

#[tauri::command(async)]
fn read_text(path: String) -> Result<String, String> {
    preview::read_text(Path::new(&path))
}

#[tauri::command(async)]
fn write_text(path: String, text: String, base: Option<String>) -> Result<bool, String> {
    preview::write_text(Path::new(&path), &text, base.as_deref())
}

/// Files with changes that are not saved yet, as the page counts them.
static UNSAVED_FILES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

#[tauri::command]
fn files_unsaved(count: usize) {
    UNSAVED_FILES.store(count, std::sync::atomic::Ordering::Relaxed);
}

fn unsaved_files() -> usize {
    UNSAVED_FILES.load(std::sync::atomic::Ordering::Relaxed)
}

#[tauri::command]
fn preview_nav(handle: AppHandle, action: String) -> Result<(), String> {
    preview::navigate(&handle, &action)
}

/// Plan limits for the given agents: local files, plus live account usage every 5 minutes. `fresh`: ask providers again.
#[tauri::command(async)]
async fn usage(app: State<'_, App>, agents: Vec<String>, fresh: Option<bool>) -> Result<Vec<usage::Usage>, String> {
    // Off the main thread: every 5 minutes this asks Anthropic / Codex (up to 10 s).
    let state = app.hooks.state_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if fresh == Some(true) {
            usage::forget_answers();
        }
        usage::usage(&agents, &state, &env::home())
    })
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn routing_get(lock: State<lock::Lock>) -> Result<router::Store, String> {
    unlocked(&lock)?; router::load(&env::support_dir())
}
#[tauri::command]
fn routing_save(lock: State<lock::Lock>, rules: Vec<router::Rule>) -> Result<(), String> {
    unlocked(&lock)?; router::set_rules(&env::support_dir(), rules)
}
/// Agents permitted for Auto routing under the chat's permission/scope policy.
/// Antigravity (`agy`) enforces Ask/Read/Edit/Yolo via ACP mode config (`chat::policy`),
/// whereas legacy Gemini CLI and OpenCode remain ask-only.
fn routing_allowed_agents(permission: Option<chat::Permission>, unscoped: Option<bool>) -> Vec<&'static str> {
    if unscoped == Some(true) {
        vec!["claude"]
    } else if permission.is_some_and(|p| p != chat::Permission::Ask) {
        vec!["claude", "codex", "agy"]
    } else {
        vec!["claude", "codex", "gemini", "agy", "opencode"]
    }
}

/// Resolve only: the launcher/chat still owns human launch and permission gates.
#[tauri::command(async)]
async fn routing_resolve(
    handle: AppHandle,
    lock: State<'_, lock::Lock>,
    agent: String,
    model: String,
    effort: String,
    account_id: String,
    prompt: String,
    profile: Option<router::Profile>,
    excluded: Option<Vec<String>>,
    candidates: Option<Vec<String>>,
    permission: Option<chat::Permission>,
    unscoped: Option<bool>,
    has_images: Option<bool>,
    bot_call_chat: Option<String>,
) -> Result<router::Decision, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut av = if agent != router::AUTO {
            router::Availability::default()
        } else if permission.is_none() && unscoped.is_none() && candidates.is_none() {
            routing_runtime::current_availability(&[])
        } else {
            let mut allowed = routing_allowed_agents(permission, unscoped);
            if let Some(candidates) = &candidates {
                allowed.retain(|id| candidates.iter().any(|candidate| candidate == id));
            }
            if allowed.contains(&"opencode") {
                let supported = agents::which("opencode")
                    .and_then(|path| routing_runtime::capture(&path, &["--version"], std::time::Duration::from_secs(3)))
                    .is_some_and(|version| chat::opencode_version_supported(&version));
                if !supported { allowed.retain(|id| *id != "opencode"); }
            }
            if allowed.is_empty() { router::Availability::default() }
            else { routing_runtime::current_availability(&allowed) }
        };
        // Never silently pick paid API-key accounts when Auto routes without an explicit account.
        if agent == router::AUTO && account_id.is_empty() {
            routing_runtime::strip_paid_accounts(&mut av, &accounts::list(&env::support_dir(), &env::home()));
        }
        let mut profile = profile.unwrap_or_else(|| router::profile_from_prompt(&prompt));
        profile.needs_vision |= has_images.unwrap_or(false);
        let excluded = excluded.unwrap_or_default();
        if agent == router::AUTO
            && bot_call_chat.as_deref().is_some_and(|chat| !bot_calls::chat_has_consent(&handle, chat))
        {
            routing_runtime::record_excluded_cooldown(&excluded);
            return router::resolve_with(&env::support_dir(), "session", &profile, &av, &excluded,
                chrono::Utc::now().timestamp_millis(), true);
        }
        routing_runtime::choose(&env::support_dir(), "session", &agent, &model, &effort, &account_id, &profile, &av, &excluded)
    }).await.map_err(|e| e.to_string())?
}
/// Why the account cannot take work with this model now, for a chat that Auto moved away from it. None: its limit is back.
#[tauri::command(async)]
async fn routing_limited(lock: State<'_, lock::Lock>, agent: String, account_id: String, model: String) -> Result<Option<String>, String> {
    unlocked(&lock)?;
    router::validate_choice(&agent, &model, "")?;
    tauri::async_runtime::spawn_blocking(move || {
        routing_runtime::limited(&routing_runtime::current_availability(&[agent.as_str()]), &agent, &account_id, &model)
    }).await.map_err(|e| e.to_string())
}
#[tauri::command(async)]
async fn routing_status(lock: State<'_, lock::Lock>, a: State<'_, automations::AppAutomations>, o: State<'_, orchestrator::AppOrchestrator>) -> Result<routing_runtime::RuntimeStatus, String> {
    unlocked(&lock)?;
    let bots = a.0.list().iter().filter(|b| a.0.runs(&b.id).iter().any(|r| r.status == automations::RunStatus::Running)).count();
    let workflows = o.0.list()?.iter().flat_map(|w| &w.workflow.nodes).filter(|n| n.status == workflow::NodeStatus::Running).count();
    tauri::async_runtime::spawn_blocking(move || {
        let mut status = routing_runtime::status(); status.active_background = bots + workflows; status
    }).await.map_err(|e| e.to_string())
}

/// The panel behind the temperature: the page asks every 2 s while it is open.
#[tauri::command(async)]
fn cpu_details(
    lock: State<lock::Lock>,
    app: State<App>,
    chats: State<chat::Chats>,
    cpu: State<cpu::Monitor>,
    processes: bool,
) -> Result<cpu::Details, String> {
    unlocked(&lock)?;
    Ok(cpu.details(&work_roots(&app, &chats), processes))
}

/// What the guard against overheating is doing (thermal.rs).
#[tauri::command(async)]
fn thermal_status(guard: State<thermal::Guard>, cpu: State<cpu::Monitor>) -> Heat {
    heat(guard.status(), &cpu)
}

/// The status with what may be the reason: a hot Mac is not always a busy processor.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Heat {
    #[serde(flatten)]
    status: thermal::Status,
    /// %, the last 10 s; None where Desk cannot tell.
    cpu_busy: Option<f32>,
    gpu_busy: Option<f32>,
}

fn heat(status: thermal::Status, cpu: &cpu::Monitor) -> Heat {
    Heat { status, cpu_busy: cpu.cpu(), gpu_busy: cpu.gpu() }
}

/// The tiles, chats and running bots with their first process.
fn work_roots(app: &App, chats: &chat::Chats) -> Vec<cpu::Root> {
    let mut roots = app.sessions.pids();
    roots.extend(chats.pids());
    roots.extend(heavy::tracked_roots());
    roots
}

/// The queue of heavy work (heavy/). `fresh`: also what runs right now, for the open panel.
#[tauri::command(async)]
fn work_status(app: State<App>, chats: State<chat::Chats>, cpu: State<cpu::Monitor>, guard: State<thermal::Guard>, fresh: bool) -> heavy::View {
    guard.work_view(fresh, cpu.busy(), || work_roots(&app, &chats))
}

/// "I need the power" and back.
#[tauri::command]
fn work_power(lock: State<lock::Lock>, guard: State<thermal::Guard>, on: bool) -> Result<(), String> {
    unlocked(&lock)?;
    guard.need_power(on);
    Ok(())
}

/// Clears Desk's saved Rust target templates (APFS CoW store). Returns freed bytes.
#[tauri::command(async)]
fn work_shared_clear(lock: State<lock::Lock>) -> Result<u64, String> {
    unlocked(&lock)?;
    Ok(heavy::shared::clear())
}

/// How much space the shared compilation takes. Only the open Options ask: it may start counting.
#[tauri::command(async)]
fn work_shared_usage() -> heavy::shared::SharedUsage {
    heavy::shared::usage()
}

/// Options → Płynna praca → Chmura. `paths`: the projects on the screen.
#[tauri::command(async)]
fn cloud_status(cloud: State<AppCloud>, paths: Vec<PathBuf>) -> cloud::View {
    cloud.0.view(&paths)
}

#[tauri::command]
fn cloud_rules(lock: State<lock::Lock>, cloud: State<AppCloud>, auto: bool, reserve: u8, at_once: u8) -> Result<(), String> {
    unlocked(&lock)?;
    cloud::change(&cloud.0.consents, &cloud::file(&env::support_dir()), |c| {
        c.rules(auto, reserve, at_once);
        Ok(())
    })
}

/// The owner's yes for one project, only from the window: agents have no way to call it.
#[tauri::command]
fn cloud_consent(lock: State<lock::Lock>, cloud: State<AppCloud>, path: PathBuf, services: std::collections::BTreeSet<cloud::Service>) -> Result<(), String> {
    unlocked(&lock)?;
    cloud::change(&cloud.0.consents, &cloud::file(&env::support_dir()), |c| c.set(&path, services))
}

/// Pre-launch evaluation of `decide`: fresh `heavy::View.full`, account limits, measured cost, main project of worktrees.
#[tauri::command(async)]
fn cloud_decide(handle: AppHandle, path: PathBuf, agent: String, wish: cloud::Wish, needs_computer: bool, account: Option<String>) -> Result<cloud::Assessment, String> {
    let service = cloud::Service::from_agent(&agent).ok_or_else(|| tr!("Ten agent nie pracuje w chmurze", "This agent does not work in the cloud"))?;
    let windows = cloud_limits(&handle, service, account.as_deref());
    Ok(cloud_verdict(&handle, wish, &path, service, needs_computer, &windows))
}

#[tauri::command]
fn cloud_runs(cloud: State<AppCloud>) -> Vec<cloud::runner::RunView> {
    cloud.0.runs()
}

#[tauri::command(async)]
fn cloud_run_action(lock: State<lock::Lock>, cloud: State<AppCloud>, id: String, action: cloud::runner::Action) -> Result<cloud::runner::RunView, String> {
    unlocked(&lock)?;
    cloud.0.act(&id, action)
}

/// "Resume" after an emergency stop. Refused, with the reason, until the processor has cooled down.
#[tauri::command(async)]
fn thermal_resume(lock: State<lock::Lock>, guard: State<thermal::Guard>, cpu: State<cpu::Monitor>) -> Result<Heat, String> {
    unlocked(&lock)?;
    guard.resume().map(|status| heat(status, &cpu)).map_err(|why| match why {
        thermal::Refusal::Hot(avg) => {
            let (c, at) = (avg.round(), guard.status().emergency as f32 - thermal::RESUME_MARGIN);
            tr!(
                format!("Najgorętszy czujnik ma jeszcze {c}°C. Sesje wznowisz od {at}°C albo po wyłączeniu zatrzymania w Opcjach."),
                format!("The hottest sensor is still at {c}°C. The sessions can resume from {at}°C, or once the stop is off in Options.")
            )
        }
        thermal::Refusal::Critical => tr!(
            "macOS wciąż zgłasza krytyczną temperaturę. Sesje wznowisz, gdy to minie, albo po wyłączeniu zatrzymania w Opcjach.",
            "macOS still reports a critical temperature. The sessions can resume once it passes, or once the stop is off in Options."
        )
        .to_string(),
    })
}

/// Can this Mac's fans be driven, and is the permission installed.
#[tauri::command(async)]
fn fans_info() -> fans::Info {
    fans::info()
}

/// The one admin password prompt for the fans.
#[tauri::command(async)]
fn fans_install(lock: State<lock::Lock>) -> Result<fans::Info, String> {
    unlocked(&lock)?;
    fans::install()
}

/// The fans go back to macOS and stay there while the password prompt is open.
#[tauri::command(async)]
fn fans_uninstall(lock: State<lock::Lock>, guard: State<thermal::Guard>) -> Result<fans::Info, String> {
    unlocked(&lock)?;
    guard.pause_fans();
    let result = fans::uninstall(&env::support_dir());
    if result.is_ok() {
        guard.drop_fan_mode();
    }
    guard.resume_fans();
    result
}

#[tauri::command(async)]
fn accounts_list() -> Vec<accounts::Account> {
    accounts::list(&env::support_dir(), &env::home())
}

/// Prepares one Claude conversation for a confirmed account change. Main
/// webview only, unavailable while locked; never exposed through remote/MCP.
#[tauri::command(async)]
async fn prepare_account_switch(
    app: State<'_, App>,
    lock: State<'_, lock::Lock>,
    path: String,
    from_account: String,
    to_account: String,
    resume: Option<String>,
) -> Result<Option<String>, String> {
    unlocked(&lock)?;
    let support = env::support_dir();
    let mut live = app.terminals();
    live.extend(app.owners().chats.values().map(|tile| tile.info.clone()));
    if !live.iter().any(|s| {
        s.agent == "claude" && s.path == path
            && (s.account == from_account || (s.account.is_empty() && from_account == "claude-default"))
    }) {
        return Err(tr!("Ta sesja zmieniła się lub została zakończona.", "This session changed or has ended.").into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        accounts::prepare_account_switch(&support, &env::home(), Path::new(&path), &from_account, &to_account, resume.as_deref())
    }).await.map_err(|e| e.to_string())?
}

/// As `prepare_account_switch`, for a chat that has no session: it goes on at another account.
#[tauri::command]
async fn chat_carry_session(
    lock: State<'_, lock::Lock>,
    path: String,
    from_account: Option<String>,
    to_account: Option<String>,
    session: String,
) -> Result<bool, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || {
        accounts::carry_session(&env::support_dir(), &env::home(), Path::new(&path), from_account.as_deref(), to_account.as_deref(), &session)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn account_add(agent: String, name: String) -> Result<accounts::AddedAccount, String> {
    let added = accounts::add(&env::support_dir(), &env::home(), &agent, &name)?;
    install_builtin_skills();
    Ok(added)
}

/// The skills of Desk for every agent. Only from the installed Desk and for its own person:
/// a development build or a Desk with a folder elsewhere must not leave links in their home.
fn hands_out_skills() -> bool {
    !env::is_dev() && env::support_dir().starts_with(env::home())
}

fn install_builtin_skills() {
    if !hands_out_skills() { return; }
    if let Err(e) = accounts::skills_hub::builtin::install(&env::support_dir(), &env::home()) { eprintln!("Built-in skills: {e}"); }
}

/// Keeps the other agents the same as Claude for as long as Desk runs. A development build does it too, because it acts only
/// on a consent given in this very Desk.
fn keep_skills_same(app: AppHandle) {
    accounts::skills_hub::share::watch(env::support_dir(), env::home(), move || { let _ = app.emit_to("main", "skills-share://news", ()); });
}

/// A development build does not come with a question about the real agents of this computer, unless a trial asks for it.
fn asks_about_skills() -> bool {
    hands_out_skills() || env::is_dev() && std::env::var_os("DESK_ASK_SKILLS").is_some_and(|v| v == "1")
}

/// The design skills that come with Desk, for Options → Agents.
#[tauri::command(async)]
async fn design_skills(lock: State<'_, lock::Lock>) -> Result<accounts::skills_hub::builtin::DesignSkills, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(|| accounts::skills_hub::builtin::design(&env::support_dir(), &env::home(), hands_out_skills()))
        .await.map_err(|_| "Nie udało się odczytać skilli.".to_string())?
}

/// `skill`: one of them; without it, the whole set.
#[tauri::command(async)]
async fn design_skills_set(lock: State<'_, lock::Lock>, skill: Option<String>, enabled: bool) -> Result<accounts::skills_hub::builtin::DesignSkills, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || {
        accounts::skills_hub::builtin::set_design(&env::support_dir(), &env::home(), hands_out_skills(), skill.as_deref(), enabled)
    }).await.map_err(|_| "Nie udało się zapisać ustawienia.".to_string())?
}

#[tauri::command]
fn account_rename(id: String, name: String) -> Result<(), String> {
    accounts::rename(&env::support_dir(), &id, &name)
}

/// The account's folder moves to Desk's trash folder; the path is returned.
#[tauri::command]
fn account_remove(id: String) -> Result<String, String> {
    let previous = resolve_codex_call_account();
    let path = accounts::remove(&env::support_dir(), &id)?;
    if previous != resolve_codex_call_account() {
        remote_audio_codex::notify_call_voice_policy_changed();
    }
    Ok(path.display().to_string())
}

#[tauri::command]
fn account_set_default(id: String) -> Result<(), String> {
    let previous = resolve_codex_call_account();
    accounts::set_default(&env::support_dir(), &id)?;
    if previous != resolve_codex_call_account() {
        remote_audio_codex::notify_call_voice_policy_changed();
    }
    Ok(())
}

/// Limits per account (local files, plus what each provider tells about itself). `fresh`: ask the providers again.
#[tauri::command(async)]
async fn accounts_usage(app: State<'_, App>, agents: Vec<String>, fresh: Option<bool>) -> Result<Vec<accounts::AccountReport>, String> {
    let state = app.hooks.state_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if fresh == Some(true) {
            usage::forget_answers();
        }
        accounts::report(&env::support_dir(), &env::home(), &state, &agents)
    })
        .await
        .map_err(|e| e.to_string())
}

/// Share Claude's skills and MCP servers with the other agents (read-only on Claude's side).
#[tauri::command]
fn skills_mcp_sync(extra_projects: Vec<String>) -> Result<accounts::SyncReport, String> {
    accounts::sync_shared(&env::support_dir(), &env::home(), &extra_projects)
}

/// Who has the skills of Claude, for the screen „Skills and connections”.
#[tauri::command(async)]
async fn skills_share_load(lock: State<'_, lock::Lock>, extra_projects: Vec<String>) -> Result<accounts::skills_hub::share::Overview, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || {
        use accounts::skills_hub::share;
        let here = share::installed();
        // Without the consent it hands out nothing; see `share::run`.
        if let Err(e) = share::run(&env::support_dir(), &env::home(), &here) { eprintln!("Shared skills: {e}"); }
        share::overview(&env::support_dir(), &env::home(), &extra_projects, &here)
    }).await.map_err(|_| "Nie udało się odczytać skilli.".to_string())?
}

#[tauri::command(async)]
async fn skills_share_give(lock: State<'_, lock::Lock>, agents: Vec<String>, links: Vec<accounts::skills_hub::share::Choice>, keep: accounts::skills_hub::share::Keep) -> Result<accounts::skills_hub::share::Done, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || accounts::skills_hub::share::give(&env::support_dir(), &env::home(), &agents, &links, &keep))
        .await.map_err(|_| "Nie udało się zapisać ustawienia.".to_string())?
}

#[tauri::command(async)]
async fn skills_share_undo(lock: State<'_, lock::Lock>, id: u64) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || accounts::skills_hub::share::undo(&env::support_dir(), &env::home(), id))
        .await.map_err(|_| "Nie udało się cofnąć zmiany.".to_string())?
}

#[tauri::command(async)]
async fn skills_share_skill(lock: State<'_, lock::Lock>, extra_projects: Vec<String>, id: String, agents: Vec<String>, enabled: bool) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || accounts::skills_hub::share::set_skill(&env::support_dir(), &env::home(), &extra_projects, &id, &agents, enabled))
        .await.map_err(|_| "Nie udało się zapisać ustawienia.".to_string())?
}

#[tauri::command(async)]
async fn skills_share_link(lock: State<'_, lock::Lock>, extra_projects: Vec<String>, link: accounts::skills_hub::share::Choice, agents: Vec<String>, enabled: bool) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || accounts::skills_hub::share::set_link(&env::support_dir(), &env::home(), &extra_projects, &link, &agents, enabled))
        .await.map_err(|_| "Nie udało się zapisać ustawienia.".to_string())?
}

#[tauri::command(async)]
async fn skills_share_only_claude(lock: State<'_, lock::Lock>, id: String) -> Result<(), String> {
    unlocked(&lock)?;
    accounts::skills_hub::share::only_claude(&env::support_dir(), &id)
}

#[tauri::command(async)]
async fn skills_share_keep(lock: State<'_, lock::Lock>, keep: bool, keys: bool) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || {
        use accounts::skills_hub::share;
        share::set(&env::support_dir(), &env::home(), &share::installed(), keep, keys)
    }).await.map_err(|_| "Nie udało się zapisać ustawienia.".to_string())?
}

/// The one question about keeping the agents the same, and what Desk did by itself since the last time. `seen`: what the
/// window has just shown.
#[tauri::command(async)]
async fn skills_share_news(lock: State<'_, lock::Lock>, seen: Vec<String>) -> Result<accounts::skills_hub::share::News, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || {
        use accounts::skills_hub::share;
        share::news(&env::support_dir(), &env::home(), &share::installed(), asks_about_skills(), &seen)
    }).await.map_err(|_| "Nie udało się odczytać skilli.".to_string())?
}

#[tauri::command(async)]
async fn account_api_add(lock: State<'_, lock::Lock>, provider: String, name: String, secret: String, model: Option<String>) -> Result<accounts::Account, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || {
        let added = accounts::api_keys::add(&env::support_dir(), &env::home(), &provider, &name, &secret, model.as_deref())?;
        install_builtin_skills();
        Ok(added)
    }).await.map_err(|_| "Nie udało się dodać konta API.".to_string())?
}
#[tauri::command(async)]
fn account_usage_history(lock: State<'_, lock::Lock>) -> Result<Vec<usage::history::Sample>, String> {
    unlocked(&lock)?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    usage::history::read(&env::support_dir(), now)
}
#[tauri::command(async)]
async fn skills_hub_load(lock: State<'_, lock::Lock>, extra_projects: Vec<String>) -> Result<accounts::skills_hub::Inventory, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || accounts::skills_hub::load(&env::support_dir(), &env::home(), &extra_projects))
        .await.map_err(|_| "Nie udało się odczytać skilli.".to_string())?
}
#[tauri::command(async)]
async fn skills_hub_toggle(lock: State<'_, lock::Lock>, extra_projects: Vec<String>, kind: String, id: String, agent: String, enabled: bool) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || accounts::skills_hub::toggle(&env::support_dir(), &env::home(), &extra_projects, &kind, &id, &agent, enabled))
        .await.map_err(|_| "Nie udało się zapisać ustawienia.".to_string())?
}
#[tauri::command(async)]
async fn skills_hub_add(lock: State<'_, lock::Lock>, extra_projects: Vec<String>, input: accounts::skills_hub::AddInput) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || accounts::skills_hub::add(&env::support_dir(), &env::home(), &extra_projects, input))
        .await.map_err(|_| "Nie udało się dodać serwera MCP.".to_string())?
}
#[tauri::command(async)]
async fn skills_hub_test(lock: State<'_, lock::Lock>, extra_projects: Vec<String>, id: String) -> Result<skills_probe::ResultInfo, String> {
    unlocked(&lock)?;
    let config = tauri::async_runtime::spawn_blocking(move || accounts::skills_hub::test_config(&env::support_dir(), &env::home(), &extra_projects, &id))
        .await.map_err(|_| "Nie udało się odczytać serwera MCP.".to_string())??;
    unlocked(&lock)?;
    skills_probe::probe(config).await
}

/// Folder for plain conversations (⌘R) that belong to no project.
#[tauri::command]
fn chat_dir() -> Result<String, String> {
    let dir = env::support_dir().join("rozmowa");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Claude reads this as the folder's instructions; yours to edit, never overwritten.
    let md = dir.join("CLAUDE.md");
    let existing = std::fs::read_to_string(&md).unwrap_or_default();
    const OLD_CHAT_MD: &str = "# Rozmowa\n\nTo nie jest projekt, tylko zwykła rozmowa, jak w czacie. Rozmawiamy o czymkolwiek.\nOdpowiadaj wprost i zwięźle. Nie przeglądaj tego folderu, nie twórz plików i nie\nuruchamiaj poleceń, chyba że wyraźnie o to poproszę.\n";
    if !md.exists() || existing == OLD_CHAT_MD {
        std::fs::write(&md, CHAT_MD).map_err(|e| e.to_string())?;
    }
    Ok(dir.display().to_string())
}

pub(crate) const CHAT_MD: &str = "# Rozmowa

To nie jest projekt, tylko zwykła rozmowa, jak w czacie. Rozmawiamy o czymkolwiek.
Odpowiadaj wprost i zwięźle. Nie przeglądaj tego folderu, nie twórz plików i nie
uruchamiaj poleceń, chyba że wyraźnie o to poproszę.

Masz serwer MCP „desk”: widzisz projekty, sesje, czekające zgody i limity
(`desk_state`, `list_projects`, `list_sessions`). Gdy właściciel mówi, żeby
założyć projekt i przejść z rozmową, wywołaj `create_project`, potem
`handoff_conversation` ze streszczeniem i ostatnimi wiadomościami. Desk sam
przełączy widok. `focus_session` przełącza na istniejącą sesję, a `open_screen`
otwiera wybrany ekran Deska.
";

#[tauri::command(async)]
fn open_external(url: String, browser: Option<String>) -> Result<(), String> {
    preview::open_external(&url, browser.as_deref().unwrap_or("auto"))
}

/// desk's window. Not `get_webview_window("main")`: that finds nothing once
/// the side panel's preview (a second webview) is inside the window, which
/// left the dropdown, the lock and the window's place without a window until
/// desk restarted.
pub(crate) fn main_window<R: tauri::Runtime, M: Manager<R>>(app: &M) -> Option<tauri::Window<R>> {
    app.get_window("main")
}

/// Options changed the dropdown (⌘`): register or drop the shortcut, refit the window.
#[tauri::command]
fn dropdown_apply(
    handle: AppHandle,
    keys: Option<std::collections::BTreeMap<String, String>>,
) -> Result<(), String> {
    dropdown::apply_with_keys(&handle, keys)
}

/// The button in place of the traffic lights: from the dropdown back to the window.
#[tauri::command]
fn dropdown_leave(handle: AppHandle) {
    dropdown::leave(&handle);
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct BotListItem {
    #[serde(flatten)]
    bot: automations::Bot,
    #[serde(skip_serializing_if = "Option::is_none")]
    webhook_url: Option<String>,
    /// How it sleeps, for a bot that things can wake.
    #[serde(skip_serializing_if = "Option::is_none")]
    wakes: Option<automations::wakes::View>,
    /// What it still uses in the folder of Rozmowy, or why it still works there.
    #[serde(skip_serializing_if = "Option::is_none")]
    folder_note: Option<String>,
}

#[tauri::command(async)]
fn automations_list(a: State<automations::AppAutomations>) -> Result<Vec<BotListItem>, String> {
    if let Some(error) = a.0.init_error() {
        return Err(format!("Nie można odczytać zapisanych botów: {error}"));
    }
    Ok(a.0.list()
        .into_iter()
        .map(|bot| {
            let webhook_url = a.0.webhook_url(&bot.id);
            let wakes = a.0.wake_view(&bot);
            let folder_note = a.0.folder_note(&bot);
            BotListItem { bot, webhook_url, wakes, folder_note }
        })
        .collect())
}

#[tauri::command]
fn automations_create(
    a: State<automations::AppAutomations>,
    lock: State<lock::Lock>,
    spec: serde_json::Value,
) -> Result<automations::Bot, String> {
    lock.require_unlocked()?;
    a.0.create(automations::new_spec(spec)?)
}

#[tauri::command]
fn automations_update(
    a: State<automations::AppAutomations>,
    lock: State<lock::Lock>,
    id: String,
    spec: automations::BotSpec,
) -> Result<automations::Bot, String> {
    lock.require_unlocked()?;
    a.0.update(&id, spec)
}

#[tauri::command]
fn automations_delete(
    handle: AppHandle,
    a: State<automations::AppAutomations>,
    lock: State<lock::Lock>,
    id: String,
) -> Result<(), String> {
    delete_bot(&handle, a, lock, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(err) = agent_browser::bring::forget_bot(&handle, &id) {
            eprintln!("the browser of a deleted bot was not emptied: {err}");
        }
    });
    Ok(())
}

fn delete_bot<R: tauri::Runtime>(handle: &AppHandle<R>, a: State<automations::AppAutomations>, lock: State<lock::Lock>, id: &str) -> Result<(), String> {
    lock.require_unlocked()?;
    a.0.delete(id)?;
    let chat = format!("bot:{id}");
    inbox::forget(handle, |c| c == chat);
    evening::forget(handle, |c| c == chat);
    if let Some(history) = handle.try_state::<chat_history::ChatHistory>() {
        let _ = history.delete(&chat);
    }
    Ok(())
}

/// What the lists still hold of bots that were deleted before Desk cleared them away. A store that cannot be read
/// names no bots, and that says nothing about them.
fn forget_deleted_bots<R: tauri::Runtime>(handle: &AppHandle<R>, engine: &automations::Automations) {
    if engine.init_error().is_some() {
        return;
    }
    let bots: std::collections::HashSet<String> = engine.list().into_iter().map(|b| format!("bot:{}", b.id)).collect();
    let gone = |chat: &str| chat.starts_with("bot:bot-") && !bots.contains(chat);
    inbox::forget(handle, gone);
    evening::forget(handle, gone);
}

fn no_such_bot() -> String {
    tr!("Nie ma już tego bota ani automatyzacji.", "This bot or automation no longer exists.").into()
}

#[tauri::command]
fn automations_pause(
    a: State<automations::AppAutomations>,
    lock: State<lock::Lock>,
    id: String,
    paused: bool,
) -> Result<automations::Bot, String> {
    lock.require_unlocked()?;
    a.0.set_paused(&id, paused)
}

/// Starts the run in the background; progress arrives as `automations://run`.
#[tauri::command]
fn automations_run_now(
    handle: AppHandle,
    a: State<automations::AppAutomations>,
    lock: State<lock::Lock>,
    id: String,
    run: Option<String>,
) -> Result<(), String> {
    unlocked(&lock)?;
    if !a.0.list().iter().any(|b| b.id == id) {
        return Err(no_such_bot());
    }
    let engine = a.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(err) = engine.run_now(&id, run) {
            let _ = handle.emit_to("main", "automations://error", err);
        }
    });
    Ok(())
}

/// Wakes a bot now with what waits for it. `sample`: a try on the newest file.
#[tauri::command]
fn automations_wake(
    handle: AppHandle,
    a: State<automations::AppAutomations>,
    lock: State<lock::Lock>,
    id: String,
    sample: bool,
) -> Result<(), String> {
    unlocked(&lock)?;
    if !a.0.list().iter().any(|b| b.id == id) {
        return Err(no_such_bot());
    }
    let engine = a.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(err) = if sample { engine.wake_try(&id) } else { engine.wake_now(&id, None) } {
            let _ = handle.emit_to("main", "automations://error", err);
        }
    });
    Ok(())
}

/// The sources of all bots are read now, also those that wait after an error.
#[tauri::command]
fn automations_look(a: State<automations::AppAutomations>, lock: State<lock::Lock>) -> Result<(), String> {
    unlocked(&lock)?;
    a.0.look_again();
    Ok(())
}

/// How often the files of the last week would have woken a bot. Only counts, before the owner saves the choice.
#[tauri::command]
async fn automations_week(lock: State<'_, lock::Lock>, folder: String, glob: String, added: bool) -> Result<usize, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || automations::folder::week(&folder, &glob, added)).await.map_err(|e| e.to_string())?
}

#[tauri::command(async)]
fn automations_runs(a: State<automations::AppAutomations>, id: String) -> Vec<automations::Run> {
    a.0.runs(&id)
}

#[tauri::command]
fn automations_memory(
    a: State<automations::AppAutomations>,
    lock: State<lock::Lock>,
    id: String,
) -> Result<String, String> {
    lock.require_unlocked()?;
    a.0.memory(&id)
}

#[tauri::command]
fn automations_save_memory(
    a: State<automations::AppAutomations>,
    lock: State<lock::Lock>,
    id: String,
    memory: String,
) -> Result<(), String> {
    lock.require_unlocked()?;
    a.0.save_memory(&id, &memory)
}

#[tauri::command]
fn automations_webhook(
    a: State<automations::AppAutomations>,
    lock: State<lock::Lock>,
    id: String,
) -> Result<automations::WebhookInfo, String> {
    lock.require_unlocked()?;
    a.0.webhook(&id)
}

#[tauri::command]
fn automations_workspace(
    a: State<automations::AppAutomations>,
    lock: State<lock::Lock>,
    id: String,
) -> Result<String, String> {
    lock.require_unlocked()?;
    Ok(a.0.workspace_dir(&id)?.to_string_lossy().into_owned())
}

#[tauri::command]
fn automations_channels(lock: State<lock::Lock>) -> Result<automations::channels::Status, String> {
    lock.require_unlocked()?;
    automations::channels::status(&env::support_dir())
}

#[tauri::command]
async fn automations_channels_save(
    lock: State<'_, lock::Lock>, input: automations::channels::Input,
) -> Result<automations::channels::Status, String> {
    lock.require_unlocked()?;
    let support = env::support_dir();
    tauri::async_runtime::spawn_blocking(move || automations::channels::save(
        &support, &automations::channels::SystemVault, input,
    )).await.map_err(|_| "Nie można zapisać ustawień kanałów.".to_string())?
}

#[tauri::command]
async fn automations_test_email(lock: State<'_, lock::Lock>, to: String) -> Result<(), String> {
    lock.require_unlocked()?;
    automations::channels::email(&to)?;
    let support = env::support_dir();
    tauri::async_runtime::spawn_blocking(move || {
        let (smtp, password) = automations::channels::smtp_secret(&support, &automations::channels::SystemVault)?;
        automations::smtp::send(&support, &smtp, &password, &to, "Desk - test e-maila", "To jest wiadomość testowa wysłana na Twoje żądanie z Desku.")
    }).await.map_err(|_| "Nie można wysłać wiadomości testowej.".to_string())?
}

#[tauri::command]
fn automations_templates() -> Vec<automations::Template> {
    automations::templates()
}

#[tauri::command]
fn is_locked(lock: State<lock::Lock>) -> bool {
    lock.is_locked()
}

#[tauri::command]
fn pty_resize(app: State<App>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    app.sessions.resize(id, cols, rows)
}

#[tauri::command]
fn pty_close(app: State<App>, id: u32) {
    app.sessions.close(id);
}

/// Resolves the non-API-key default Codex account for phone calls WITHOUT reading any API key secret.
/// Returns `None` if the default Codex account is an API-key account (ineligible for ChatGPT voice).
fn resolve_codex_call_account() -> Option<(String, Vec<(String, String)>)> {
    match accounts::codex_subscription_account(&env::support_dir(), &env::home()) {
        Ok(Some((account_id, Some(codex_home)))) => {
            Some((account_id, vec![("CODEX_HOME".into(), codex_home)]))
        }
        Ok(Some((account_id, None))) => Some((account_id, remote_audio_codex::sanitize_codex_env(&[]).ok()?)),
        Ok(None) | Err(_) => None,
    }
}

#[tauri::command]
async fn call_voice_status(
    app: AppHandle,
    refresh: Option<bool>,
) -> remote_audio_codex::CallVoiceStatus {
    let layout = app
        .try_state::<App>()
        .map(|s| layout::load(&s.layout_path))
        .unwrap_or_default();
    let choice = remote_audio_codex::normalize_call_voice(&layout.call_voice);
    let consent = remote_audio_codex::normalize_call_voice_consent(&layout.call_voice_consent);
    if choice == remote_audio_codex::CALL_VOICE_LOCAL && !refresh.unwrap_or(false) {
        return remote_audio_codex::decide_call_voice(
            choice,
            consent,
            &remote_audio_codex::CodexProbe::default(),
        );
    }
    let program = agents::which("codex");
    let Some((account_id, env_vars)) = resolve_codex_call_account() else {
        return remote_audio_codex::decide_call_voice(
            choice,
            consent,
            &remote_audio_codex::CodexProbe {
                installed: program.is_some(),
                chatgpt_plan: false,
                ..Default::default()
            },
        );
    };
    let probe = remote_audio_codex::probe_codex_cached(
        program,
        account_id,
        env_vars,
        refresh.unwrap_or(false),
    )
    .await;
    remote_audio_codex::decide_call_voice(choice, consent, &probe)
}

#[tauri::command]
fn call_voice_timings() -> Vec<call_timings::CallTimingEntry> {
    call_timings::list(&env::support_dir())
}

#[tauri::command(async)]
fn save_layout(handle: AppHandle, app: State<App>, layout: layout::Layout) -> Result<(), String> {
    if app.tmux_menu.swap(layout.tmux_menu, Ordering::Relaxed) != layout.tmux_menu {
        app.sessions.reload_config(layout.tmux_menu);
    }
    app.win_place.store(layout.win_place, Ordering::Relaxed);
    #[cfg(target_os = "macos")]
    {
        *app.mac_keys_map.lock().unwrap_or_else(|e| e.into_inner()) = layout.keys.clone();
    }
    i18n::set(&layout.language);
    let prev = layout::load(&app.layout_path);
    let mut normalized = layout.clone().normalized();
    normalized.mcp_daily_limit = normalized.mcp_daily_limit.min(mcp::MAX_DAILY_LIMIT);
    layout::save(&app.layout_path, &normalized).map_err(|e| e.to_string())?;
    if prev.call_voice != normalized.call_voice
        || prev.call_voice_consent != normalized.call_voice_consent
        || prev.bot_call_openai != normalized.bot_call_openai
    {
        remote_audio_codex::notify_call_voice_policy_changed();
    }
    #[cfg(feature = "voice")]
    if prev.tts_engine != normalized.tts_engine || prev.tts_voice != normalized.tts_voice {
        if let Some(tts) = handle.try_state::<voice::tts::Tts>() {
            tts.set_preferences(&normalized.tts_engine, &normalized.tts_voice);
            let _ = handle.emit_to("main", "voice://engine", tts.status());
        }
    }
    #[cfg(feature = "voice")]
    if prev.speech_language != normalized.speech_language {
        if let Some(stt) = handle.try_state::<voice::stt::Stt>() {
            stt.on_setting_changed();
        }
        if voice::stt::find_stt_helper().is_some() {
            if normalized.speech_language.trim().eq_ignore_ascii_case("en") {
                if handle
                    .try_state::<voice::model::TinyAsrEnModel>()
                    .is_some_and(|m| !m.installed())
                {
                    let _ = voice::model::start_tinyasr_en_download(&handle);
                }
            } else if handle
                .try_state::<voice::model::TinyAsrModel>()
                .is_some_and(|m| !m.installed())
            {
                let _ = voice::model::start_tinyasr_download(&handle);
            }
        }
    }
    if let Some(mcp) = handle.try_state::<mcp::AppMcp>() {
        mcp.0.set_config(normalized.mcp_enabled, normalized.mcp_daily_limit);
        mcp.0.set_manager_yolo(normalized.manager_yolo);
        mcp.0.set_orchestration_policy(orchestrator::OrchPolicy {
            leader_agent: normalized.leader_agent.clone(),
            nest_limit: normalized.nest_limit,
            auto_close_workers: normalized.auto_close_workers,
            coord_approve: false,
        });
    }
    if let Some(orch) = handle.try_state::<orchestrator::AppOrchestrator>() {
        orch.0.set_policy(orchestrator::OrchPolicy {
            leader_agent: normalized.leader_agent.clone(),
            nest_limit: normalized.nest_limit,
            auto_close_workers: normalized.auto_close_workers,
            coord_approve: normalized.coord_approve,
        });
    }
    if let Some(guardian) = handle.try_state::<guardian::AppGuardian>() {
        let mut disabled = normalized.guardian.clone();
        disabled.enabled = false;
        guardian.0.apply_settings(disabled);
    }
    if let Some(guard) = handle.try_state::<thermal::Guard>() {
        guard.configure(
            thermal::Mode::parse(&normalized.thermal_mode),
            normalized.thermal_limit,
            normalized.fan_steps.clone(),
            thermal::StepDown::new(normalized.fan_margin, normalized.fan_wait),
        );
        guard.set_emergency(thermal::emergency_limit(normalized.emergency_on, normalized.emergency_at));
        guard.set_smooth(normalized.smooth.clone());
    }
    // The Esc Esc guard belongs to AppKit.
    let app = handle.clone();
    let _ = handle.run_on_main_thread(move || computer::layout_changed(&app, &normalized));
    // Which cards show and who is muted.
    inbox::changed(&handle);
    Ok(())
}

/// Sessions started with ⌘U: a project command (dev server, tests...).
const RUN_AGENT: &str = "run";

/// Picks the first free instance number for a `run` session at or above `requested`
/// so concurrent launches never silently drop a command. The numbers of sleeping runs are passed over, except the
/// requested one: the window asks for it only to wake that run up.
pub(crate) fn next_free_run_instance(
    existing: &[tmux::SessionInfo],
    layout: &layout::Layout,
    path: &str,
    requested: u32,
    is_taken: impl Fn(u32) -> bool,
) -> Result<u32, String> {
    for offset in 0..1024u32 {
        let Some(candidate) = requested.checked_add(offset) else {
            break;
        };
        let used = existing
            .iter()
            .any(|s| s.path == path && s.agent == RUN_AGENT && s.instance == candidate)
            || (offset > 0 && layout.sleeps(path, RUN_AGENT, candidate))
            || is_taken(candidate);
        if !used {
            return Ok(candidate);
        }
    }
    Err(tr!(
        "nie udało się przydzielić wolnego numeru sesji uruchomienia",
        "could not allocate a free run session instance"
    )
    .into())
}


#[tauri::command]
async fn file_panel_snapshot(app: AppHandle, lock: State<'_, lock::Lock>, path: String, scope: file_panel::Scope) -> Result<file_panel::Snapshot, String> {
    unlocked(&lock)?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let base = scope.base(&app.state::<App>().sessions);
        file_panel::snapshot(Path::new(&path), base.as_deref(), &scope.edits)
    }).await.map_err(|e| e.to_string())?;
    unlocked(&lock)?; result
}
#[tauri::command]
async fn file_panel_read(lock: State<'_, lock::Lock>, path: String, file: String) -> Result<file_panel::Content, String> {
    unlocked(&lock)?;
    let result = tauri::async_runtime::spawn_blocking(move || file_panel::read(Path::new(&path), &file)).await.map_err(|e| e.to_string())?;
    unlocked(&lock)?; result
}
#[tauri::command]
async fn file_panel_diff(app: AppHandle, lock: State<'_, lock::Lock>, path: String, file: String, scope: file_panel::Scope) -> Result<String, String> {
    unlocked(&lock)?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let base = scope.base(&app.state::<App>().sessions);
        file_panel::diff(Path::new(&path), &file, base.as_deref(), &scope.edits)
    }).await.map_err(|e| e.to_string())?;
    unlocked(&lock)?; result
}
#[tauri::command(async)]
fn file_panel_external(lock: State<'_, lock::Lock>, path: String, file: String, action: String) -> Result<(), String> {
    unlocked(&lock)?;
    let root = file_panel::root(Path::new(&path))?;
    let full = file_panel::checked(&root, &file, false)?;
    // Reject links/hardlinks using the same handle-based policy as the preview.
    file_panel::bytes(&root, &file)?;
    match action.as_str() {
        "editor" => project::open_path_in_editor(&full),
        "reveal" => project::reveal(&full),
        _ => Err("Invalid file action".into()),
    }
}
#[tauri::command(async)]
fn file_panel_preview(window: tauri::Window, lock: State<'_, lock::Lock>, path: String, file: String) -> Result<(), String> {
    unlocked(&lock)?;
    file_panel_preview::open(&window, Path::new(&path), &file)
}
#[tauri::command]
fn file_panel_close(window: tauri::Window) { file_panel_preview::close(&window); }

#[tauri::command]
async fn project_files(path: String) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || project::files(Path::new(&path)))
        .await
        .unwrap_or_default()
}

/// One folder of the project, opened in the tree (`node_modules/`...).
#[tauri::command]
async fn project_dir(path: String, rel: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || project::dir(Path::new(&path), &rel))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn search_files(path: String, query: String) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || project::search(Path::new(&path), &query))
        .await
        .unwrap_or_default()
}

/// The browser web pages go to ("Brave", "Chrome"), or None for the system's.
#[tauri::command(async)]
fn browser_name(browser: String) -> Option<&'static str> {
    browser::find(&browser).map(|b| b.name)
}

/// Check for a newer signed release via `tauri-plugin-updater` (never throws for missing secrets).
#[tauri::command]
async fn update_check(handle: AppHandle) -> Result<update::UpdateCheckResult, String> {
    Ok(update::check(&handle).await)
}

/// Download, verify, install `version` and restart Desk (only after explicit user confirmation).
#[tauri::command]
async fn update_install(
    handle: AppHandle,
    lock: State<'_, lock::Lock>,
    version: String,
) -> Result<(), String> {
    unlocked(&lock)?;
    update::install(&handle, &version).await
}

#[tauri::command]
fn dropped_paths() -> Vec<String> {
    drag::paths()
}

#[tauri::command]
fn pasted_paths(lock: State<lock::Lock>) -> Result<Vec<String>, String> {
    chat::unlocked(&lock)?;
    Ok(drag::copied())
}

#[tauri::command(async)]
fn reveal_path(path: String) -> Result<(), String> {
    project::reveal(Path::new(&path))
}

#[tauri::command(async)]
fn open_in_terminal(path: String) -> Result<(), String> {
    context_open::open_in_terminal(Path::new(&path))
}

#[tauri::command(async)]
fn open_folder_in_editor(path: String) -> Result<(), String> {
    context_open::open_folder_in_editor(Path::new(&path))
}

#[tauri::command(async)]
fn open_session_window(handle: AppHandle, kind: String, id: String) -> Result<(), String> {
    context_open::open_session_window(&handle, &kind, &id)
}

#[tauri::command(async)]
fn open_file(path: String, file: String) -> Result<(), String> {
    project::open_in_editor(Path::new(&path), &file)
}

#[tauri::command(async)]
fn preview_file(
    handle: AppHandle,
    path: String,
    file: String,
    source: Option<bool>,
) -> Result<String, String> {
    let full = project::inside(Path::new(&path), &file)?;
    if source == Some(true) {
        return preview::edit_html_source(&full);
    }
    preview::open(&handle, &full.display().to_string())
}

#[tauri::command(async)]
fn run_targets(path: String) -> Vec<project::RunTarget> {
    project::run_targets(Path::new(&path))
}

#[tauri::command(async)]
fn git_branches(path: String) -> Result<Vec<String>, String> {
    git::branches(Path::new(&path))
}

#[tauri::command]
fn lens_try(command: String, output: String) -> Option<lenses::LensView> {
    lenses::try_lens(&command, &output)
}

#[tauri::command]
async fn git_switch(lock: State<'_, lock::Lock>, path: String, branch: String) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || review::journal::switch(Path::new(&path), &branch))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn tile_info(app: State<'_, App>, paths: Vec<String>) -> Result<Vec<TileInfo>, String> {
    let state = app.hooks.state_dir.clone();
    // git status may walk a large worktree; never run it on the window thread.
    tauri::async_runtime::spawn_blocking(move || {
        paths.into_iter().map(|path| {
            let dir = Path::new(&path);
            let missing = tiles::checkout::missing(dir).unwrap_or(false);
            let last = missing.then(|| tiles::checkout::saved(&state, dir)).flatten();
            TileInfo {
                missing,
                worktree_of: last.as_ref().map(|c| c.root.display().to_string()),
                branch: if missing { last.and_then(|c| c.branch) } else { tiles::checkout::observe(&state, dir) },
                dirty_count: git::dirty_count(dir),
                path,
            }
        }).collect()
    }).await.map_err(|e| e.to_string())
}

fn unlocked(lock: &lock::Lock) -> Result<(), String> {
    if lock.is_locked() {
        return Err(tr!("desk jest zablokowany", "desk is locked").into());
    }
    Ok(())
}

#[tauri::command(async)]
fn coffee_status(coffee: State<AppCoffee>) -> coffee::Status {
    coffee.0.status()
}

/// May show the macOS admin password dialog, so it runs off the main thread.
#[tauri::command(async)]
fn coffee_set(
    coffee: State<AppCoffee>,
    lock: State<lock::Lock>,
    level: coffee::Level,
) -> Result<coffee::Status, String> {
    unlocked(&lock)?;
    coffee.0.set(level)
}

#[tauri::command(async)]
fn coffee_uninstall(coffee: State<AppCoffee>, lock: State<lock::Lock>) -> Result<coffee::Status, String> {
    unlocked(&lock)?;
    coffee.0.uninstall_helper()
}

#[tauri::command(async)]
fn coffee_restore(coffee: State<AppCoffee>, lock: State<lock::Lock>) -> Result<coffee::Status, String> {
    unlocked(&lock)?;
    coffee.0.restore_sleep()
}

// --- Docker (docker.rs) ---

/// Runs `work` with the Docker of a saved server, or of this computer without `host`.
async fn on_docker<T: Send + 'static>(
    host: Option<String>,
    work: impl FnOnce(&docker::Engine) -> Result<T, docker::DockerError> + Send + 'static,
) -> Result<T, docker::DockerError> {
    tauri::async_runtime::spawn_blocking(move || {
        work(&docker_hosts::engine(&env::support_dir(), host.as_deref())?)
    })
    .await
    .map_err(|e| docker::DockerError::Other(e.to_string()))?
}

#[tauri::command(async)]
fn docker_hosts_list() -> Result<Vec<docker_hosts::DockerHost>, docker::DockerError> {
    docker_hosts::load(&env::support_dir())
}

#[tauri::command(async)]
fn docker_host_save(
    id: Option<String>,
    name: String,
    url: String,
) -> Result<docker_hosts::DockerHost, docker::DockerError> {
    docker_hosts::save(&env::support_dir(), id.as_deref(), &name, &url)
}

#[tauri::command(async)]
fn docker_host_remove(id: String) -> Result<(), docker::DockerError> {
    docker_hosts::remove(&env::support_dir(), &id)
}

/// Tests an address before it is saved, and the servers of the list. Without `url`: this computer.
#[tauri::command]
async fn docker_host_check(url: Option<String>) -> Result<docker::EngineCheck, docker::DockerError> {
    tauri::async_runtime::spawn_blocking(move || {
        docker::check(&url.map_or_else(|| Ok(docker::Engine::default()), |url| docker::Engine::remote(&url))?)
    })
    .await
    .map_err(|e| docker::DockerError::Other(e.to_string()))?
}

#[tauri::command]
async fn docker_snapshot(host: Option<String>) -> Result<docker::DockerSnapshot, docker::DockerError> {
    on_docker(host, |engine| docker::snapshot(engine, &env::support_dir())).await
}

#[tauri::command]
async fn docker_start_container(host: Option<String>, id: String) -> Result<(), docker::DockerError> {
    on_docker(host, move |engine| docker::start_container(engine, &id)).await
}

#[tauri::command]
async fn docker_stop_container(host: Option<String>, id: String) -> Result<(), docker::DockerError> {
    on_docker(host, move |engine| docker::stop_container(engine, &id)).await
}

#[tauri::command]
async fn docker_restart_container(host: Option<String>, id: String) -> Result<(), docker::DockerError> {
    on_docker(host, move |engine| docker::restart_container(engine, &id)).await
}

#[tauri::command]
async fn docker_remove_container(host: Option<String>, id: String) -> Result<(), docker::DockerError> {
    on_docker(host, move |engine| docker::remove_container(engine, &id)).await
}

#[tauri::command]
async fn docker_compose_dirs(paths: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || docker::compose_dirs(paths)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn docker_compose_up(
    project_dir: String,
    project_name: Option<String>,
    config_files: Option<Vec<String>>,
) -> Result<(), docker::DockerError> {
    let files = config_files.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        docker::compose_up_project(Path::new(&project_dir), project_name.as_deref(), &files)
    })
    .await
    .map_err(|e| docker::DockerError::Other(e.to_string()))?
}

#[tauri::command]
async fn docker_compose_down(
    project_dir: String,
    project_name: Option<String>,
    config_files: Option<Vec<String>>,
) -> Result<(), docker::DockerError> {
    let files = config_files.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        docker::compose_down_project(Path::new(&project_dir), project_name.as_deref(), &files)
    })
    .await
    .map_err(|e| docker::DockerError::Other(e.to_string()))?
}

#[tauri::command]
async fn docker_container_logs(
    host: Option<String>,
    id: String,
    tail: u32,
) -> Result<Vec<String>, docker::DockerError> {
    on_docker(host, move |engine| docker::container_logs(engine, &id, tail)).await
}

#[tauri::command]
async fn docker_logs_follow(
    logs: State<'_, DockerLogs>,
    host: Option<String>,
    id: String,
    tail: u32,
    on_line: Channel<String>,
) -> Result<u32, docker::DockerError> {
    let engine = docker_hosts::engine(&env::support_dir(), host.as_deref())?;
    let stream = docker::follow_logs(&engine, &id, tail, move |line| {
        let _ = on_line.send(line);
    })?;
    let mut guard = logs.0.lock().unwrap_or_else(|e| e.into_inner());
    guard.0 = guard.0.wrapping_add(1);
    let stream_id = guard.0;
    guard.1.insert(stream_id, stream);
    Ok(stream_id)
}

#[tauri::command]
fn docker_logs_stop(logs: State<DockerLogs>, stream_id: u32) {
    let stream = logs
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .1
        .remove(&stream_id);
    if let Some(stream) = stream {
        stream.stop();
    }
}

#[tauri::command]
fn docker_set_agent_access(
    project: String,
    access: docker::AgentAccess,
) -> Result<(), docker::DockerError> {
    docker::set_project_agent_access(&env::support_dir(), &project, access)
}

// --- Servers (servers.rs) ---

fn server_activity_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}
fn record_server_activity(handle: &AppHandle, kind: server_activity::Kind, host: &str, count: usize) -> Result<(), String> {
    let event = server_activity::append(&env::support_dir(), kind, host, count, server_activity_now())?;
    let _ = handle.emit("servers://activity", event);
    Ok(())
}
#[tauri::command]
fn servers_activity() -> Result<Vec<server_activity::Event>, String> {
    server_activity::read(&env::support_dir(), server_activity_now())
}

fn servers_inventory_path() -> PathBuf {
    env::support_dir().join("servers.json")
}

/// Parse `~/.ssh/config` and count `~/.ssh/known_hosts` entries via
/// `servers.rs`. Only text metadata is read; key files are never opened.
fn read_ssh_inventory() -> servers::ServerInventory {
    let ssh_dir = env::home().join(".ssh");
    let config = std::fs::read_to_string(ssh_dir.join("config")).unwrap_or_default();
    let known_hosts = std::fs::read_to_string(ssh_dir.join("known_hosts")).unwrap_or_default();
    servers::inventory_from_ssh_config(&config, &known_hosts)
}

fn load_servers_inventory() -> Result<servers::ServerInventory, String> {
    let path = servers_inventory_path();
    if path.exists() {
        return servers::load_inventory(&path);
    }
    Ok(read_ssh_inventory())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct MapPrompt {
    prompt: String,
    result_path: String,
    cwd: String,
}

fn servers_maps_dir() -> PathBuf {
    env::support_dir().join("server-maps")
}

#[tauri::command(async)]
fn servers_load() -> Result<servers::ServerInventory, String> {
    load_servers_inventory()
}

#[tauri::command]
fn servers_scan_ssh(handle: AppHandle) -> Result<servers::ServerInventory, String> {
    let inventory = read_ssh_inventory();
    record_server_activity(&handle, server_activity::Kind::Scanned, "", inventory.hosts.len())?;
    Ok(inventory)
}

#[tauri::command]
fn servers_save(handle: AppHandle, inventory: servers::ServerInventory) -> Result<(), String> {
    let before = load_servers_inventory()?;
    servers::save_inventory(&servers_inventory_path(), &inventory)?;
    for (kind, host, count) in server_activity::inventory_changes(&before, &inventory) {
        record_server_activity(&handle, kind, &host, count)?;
    }
    Ok(())
}

#[tauri::command]
fn servers_map_prompt(handle: AppHandle, alias: String) -> Result<MapPrompt, String> {
    let inv = load_servers_inventory()?;
    let host = inv
        .hosts
        .iter()
        .find(|h| h.alias == alias)
        .ok_or_else(|| format!("servers: unknown host {alias}"))?;
    // The chat runs in a folder of its own for this host; the result lands in it too.
    let (dir, path) = servers::map_paths(&servers_maps_dir(), &host.alias)?;
    let result_path = path.display().to_string();
    let prompt = servers::discovery_prompt(host, &result_path)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("servers: {e}"))?;
    record_server_activity(&handle, server_activity::Kind::Prepared, &alias, 0)?;
    Ok(MapPrompt {
        prompt,
        result_path,
        cwd: dir.display().to_string(),
    })
}

#[tauri::command]
fn servers_map_result(handle: AppHandle, alias: String) -> Result<Option<servers::ServerInventory>, String> {
    let (_, path) = servers::map_paths(&servers_maps_dir(), &alias)?;
    let Some(text) = servers::read_discovery_file(&path)? else {
        return Ok(None);
    };
    let found = servers::parse_discovery(&text)?;
    let current = load_servers_inventory()?;
    let merged = servers::merge_discovery(&current, &alias, &found)?;
    servers::save_inventory(&servers_inventory_path(), &merged)?;
    match std::fs::remove_file(&path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("servers: {e}")),
    }
    record_server_activity(&handle, server_activity::Kind::Mapped, &alias, found.len())?;
    Ok(Some(merged))
}

// --- Review / git / gh (review.rs) ---

#[tauri::command]
async fn review_status(path: String) -> Result<review::RepoStatus, String> {
    tauri::async_runtime::spawn_blocking(move || review::status(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_diff(
    path: String,
    staged: bool,
    file: Option<String>,
    branch: Option<String>,
) -> Result<Vec<review::DiffFile>, String> {
    tauri::async_runtime::spawn_blocking(move || match branch {
        Some(branch) => review::branch_diff(Path::new(&path), &branch),
        None => review::diff(Path::new(&path), staged, file.as_deref()),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_stage_path(lock: State<'_, lock::Lock>, path: String, file: String) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || review::journal::stage(Path::new(&path), &file))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_unstage_path(lock: State<'_, lock::Lock>, path: String, file: String) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || review::journal::unstage(Path::new(&path), &file))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_stage_hunk(
    lock: State<'_, lock::Lock>,
    path: String,
    file: String,
    hunk: review::DiffHunk,
    line: Option<usize>,
) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || review::journal::stage_selection(Path::new(&path), &file, &hunk, line))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_untracked_diff(path: String, file: String) -> Result<Option<review::DiffFile>, String> {
    tauri::async_runtime::spawn_blocking(move || review::untracked_diff(Path::new(&path), &file))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_graph(path: String, limit: u32, all: bool) -> Result<Vec<review::GraphCommit>, String> {
    tauri::async_runtime::spawn_blocking(move || review::graph(Path::new(&path), limit, all))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_commit_diff(path: String, hash: String, file: Option<String>) -> Result<review::CommitDiff, String> {
    tauri::async_runtime::spawn_blocking(move || review::commit_diff(Path::new(&path), &hash, file.as_deref()))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_undo(lock: State<'_, lock::Lock>, path: String, perform: bool) -> Result<bool, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&path);
        if perform { review::journal::undo(path) } else { review::journal::available(path) }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_discard_path(lock: State<'_, lock::Lock>, path: String, file: String) -> Result<(), String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || review::journal::discard(Path::new(&path), &file))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_commit(lock: State<'_, lock::Lock>, path: String, message: String) -> Result<String, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || review::journal::commit(Path::new(&path), &message))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_list_commits(path: String, limit: u32) -> Result<Vec<review::CommitInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        review::list_commits(Path::new(&path), limit as usize)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn review_list_prs(path: String) -> Result<Vec<review::PullRequest>, review::GhError> {
    tauri::async_runtime::spawn_blocking(move || review::list_prs(Path::new(&path)))
        .await
        .map_err(|e| review::GhError::CommandFailed(e.to_string()))?
}

#[tauri::command]
async fn review_create_pr(
    path: String,
    title: String,
    body: String,
    base: Option<String>,
    draft: bool,
) -> Result<String, review::GhError> {
    tauri::async_runtime::spawn_blocking(move || {
        review::create_pr(Path::new(&path), &title, &body, base.as_deref(), draft)
    })
    .await
    .map_err(|e| review::GhError::CommandFailed(e.to_string()))?
}

#[tauri::command]
async fn review_pr_checks(
    path: String,
    pr: Option<u64>,
) -> Result<Vec<review::PrCheck>, review::GhError> {
    tauri::async_runtime::spawn_blocking(move || review::pr_checks(Path::new(&path), pr))
        .await
        .map_err(|e| review::GhError::CommandFailed(e.to_string()))?
}

#[tauri::command]
async fn review_pr_diff(path: String, pr: u64) -> Result<Vec<review::DiffFile>, review::GhError> {
    tauri::async_runtime::spawn_blocking(move || review::pr_diff(Path::new(&path), pr))
        .await
        .map_err(|e| review::GhError::CommandFailed(e.to_string()))?
}

#[tauri::command]
async fn review_list_workflows(path: String) -> Result<Vec<review::GhWorkflow>, review::GhError> {
    tauri::async_runtime::spawn_blocking(move || review::list_workflows(Path::new(&path)))
        .await
        .map_err(|e| review::GhError::CommandFailed(e.to_string()))?
}

#[tauri::command]
async fn review_list_runs(
    path: String,
    limit: Option<u32>,
) -> Result<Vec<review::GhWorkflowRun>, review::GhError> {
    tauri::async_runtime::spawn_blocking(move || review::list_runs(Path::new(&path), limit))
        .await
        .map_err(|e| review::GhError::CommandFailed(e.to_string()))?
}

#[tauri::command]
async fn review_dispatch_workflow(
    path: String,
    workflow: String,
    ref_name: Option<String>,
) -> Result<(), review::GhError> {
    tauri::async_runtime::spawn_blocking(move || {
        review::dispatch_workflow(Path::new(&path), &workflow, ref_name.as_deref())
    })
    .await
    .map_err(|e| review::GhError::CommandFailed(e.to_string()))?
}

#[tauri::command]
async fn review_rerun_workflow(
    path: String,
    run_id: u64,
    failed_only: bool,
) -> Result<(), review::GhError> {
    tauri::async_runtime::spawn_blocking(move || {
        review::rerun_workflow(Path::new(&path), run_id, failed_only)
    })
    .await
    .map_err(|e| review::GhError::CommandFailed(e.to_string()))?
}

// --- Local MCP server "desk" (mcp.rs) ---

struct DesktopMcpHost {
    app: AppHandle,
    approvals_tx: std::sync::mpsc::Sender<Vec<mcp::PendingApproval>>,
}

impl DesktopMcpHost {
    fn new(app: AppHandle) -> Self {
        let (approvals_tx, approvals_rx) = std::sync::mpsc::channel::<Vec<mcp::PendingApproval>>();
        let notify_app = app.clone();
        let _ = std::thread::Builder::new()
            .name("mcp-approvals".into())
            .spawn(move || {
                while let Ok(pending) = approvals_rx.recv() {
                    owner_events::approvals(&notify_app, &pending);
                }
            });
        Self { app, approvals_tx }
    }

    /// The words of Claude, when the limit of the account stopped a session in its terminal before it did anything.
    fn stopped_in_terminal(&self, slug: &str, account: Option<&str>, since_ms: i64) -> Option<String> {
        let until = std::time::Instant::now() + FIRST_MOMENTS;
        while std::time::Instant::now() < until {
            match mirror::first_words(&self.app.state::<App>().hooks.state_dir, slug, since_ms) {
                mirror::FirstWords::Limit { said, at_ms } => {
                    note_limit("claude", account, &said, at_ms);
                    return Some(said);
                }
                mirror::FirstWords::Works => return None,
                mirror::FirstWords::None => std::thread::sleep(std::time::Duration::from_millis(300)),
            }
        }
        None
    }
}

/// How long a delegated session is looked at before its lead gets the answer. It ends as soon as the agent works.
const FIRST_MOMENTS: std::time::Duration = std::time::Duration::from_secs(12);

/// Keeps the limit that stopped a session in a terminal. No account: the agent's default one.
fn note_limit(agent: &str, account: Option<&str>, said: &str, at_ms: i64) {
    use chrono::TimeZone;
    let support = env::support_dir();
    let id = accounts::resolve_env(&support, &env::home(), agent, account.filter(|a| !a.is_empty())).ok().and_then(|(id, _)| id);
    if let (Some(id), Some(at)) = (id, chrono::Local.timestamp_millis_opt(at_ms).single()) {
        spent::note(&support, agent, &id, said, at, None);
    }
}

/// A session in a terminal has come to rest: was it the limit of its account?
pub(crate) fn note_terminal_limit(app: &AppHandle, slug: &str) {
    let Some(state) = app.try_state::<App>() else { return };
    let Some((said, at_ms)) = mirror::limit_said(&state.hooks.state_dir, slug) else { return };
    if let Some(info) = state.terminals().into_iter().find(|s| s.slug == slug && s.agent == "claude") {
        note_limit("claude", Some(&info.account), &said, at_ms);
    }
}

/// The limit that ended the last turn of a session in a terminal, from the record of the CLI and not from what the agent wrote.
#[tauri::command(async)]
fn session_limit(app: State<App>, lock: State<lock::Lock>, slug: String) -> Result<Option<String>, String> {
    unlocked(&lock)?;
    let known = app.terminals().into_iter().any(|s| s.slug == slug && s.agent == "claude");
    Ok(known.then(|| mirror::limit_said(&app.hooks.state_dir, &slug)).flatten().map(|(said, _)| said))
}

fn workflow_run_state_str(state: orchestrator::RunState) -> &'static str {
    match state {
        orchestrator::RunState::Idle => "idle",
        orchestrator::RunState::Running => "running",
        orchestrator::RunState::Paused => "paused",
        orchestrator::RunState::Done => "done",
        orchestrator::RunState::Failed => "failed",
        orchestrator::RunState::Stopped => "stopped",
    }
}

impl mcp::McpHost for DesktopMcpHost {
    fn computer_control(&self, actor: &str, action: computer::Action, voice: bool, alive: &dyn Fn() -> bool) -> Result<serde_json::Value, String> {
        computer::run(&self.app, actor, action, voice, alive)
    }
    fn look_at_screen(&self) -> Result<serde_json::Value, String> {
        let seen = screen::look(&self.app, true)?;
        // Desk has no further use for the file: the picture goes with the answer.
        let _ = std::fs::remove_file(&seen.path);
        Ok(serde_json::json!({ "app": seen.target_app, "window": seen.target_window, "image": seen.png_base64, "mimeType": "image/png" }))
    }
    fn note_for_session(&self, chat: &str, text: &str) -> Result<usize, String> { remarks::note(&self.app, chat, text) }
    fn take_said(&self, order: &str) -> bool { voice::heard::take(order) }
    fn spoken(&self, usual: Option<&str>, said: &mcp::Spoken) -> Result<serde_json::Value, String> { phone_host::spoken(&self.app, usual, said) }
    fn api_bot_profiles(&self) -> Result<serde_json::Value, String> { api_bots::profiles_for_mcp() }
    fn ask_web_chat(&self, requester: &str, provider: &str, prompt: &str) -> Result<serde_json::Value, String> {
        serde_json::to_value(api_bots::enqueue_web(requester, provider, prompt)?).map_err(|e| e.to_string())
    }
    fn web_chat_result(&self, requester: &str, id: &str) -> Result<serde_json::Value, String> {
        serde_json::to_value(api_bots::web_result(requester, id)?).map_err(|e| e.to_string())
    }
    fn ask_dot(&self, requester: &str, task: &str) -> Result<serde_json::Value, String> {
        chatgpt_dot::ask_dot_mcp(&self.app.state::<lock::Lock>(), requester, task)
    }
    fn dot_result(&self, requester: &str, id: &str) -> Result<serde_json::Value, String> {
        chatgpt_dot::dot_result_mcp(&self.app.state::<lock::Lock>(), requester, id)
    }

    fn list_projects(&self) -> Vec<discovery::Project> {
        let layout_path = self.app.state::<App>().layout_path.clone();
        let layout = layout::load(&layout_path);
        let extra = layout.extra_folders;
        let hidden = layout.hidden_projects;
        let home = env::home();
        discovery::discover(&discovery::DiscoverOptions {
            claude_projects_dir: home.join(".claude/projects"),
            home,
            max_depth: 3,
            extra: extra.into_iter().map(PathBuf::from).collect(),
        })
        .into_iter()
        .filter(|project| {
            !hidden.iter().any(|path| path == &project.path || project.worktree_of.as_ref() == Some(path))
        })
        .collect()
    }

    fn list_sessions(&self) -> Vec<remote::RemoteSession> {
        phone_host::with_chat_states(&self.app, build_remote_sessions(&self.app))
    }

    fn sessions_with_chats(&self) -> serde_json::Value {
        phone_host::sessions_for_agents(&self.app, build_remote_sessions(&self.app))
    }

    fn tune_child_session(&self, parent: &str, slug: &str, model: Option<&str>, effort: Option<&str>) -> Result<serde_json::Value, String> {
        own_child(&self.app, parent, slug)?;
        phone_host::tune(&self.app, slug, model, effort)
    }

    fn tile_depth(&self, slug: &str) -> u32 {
        tiles::depth(&self.app.state::<App>().hooks.state_dir, slug)
    }

    fn is_swarm_session(&self, slug: &str) -> bool {
        self.app.try_state::<flow::host::AppFlows>().is_some_and(|f| f.0.is_swarm_session(slug))
    }

    fn list_bots(&self) -> Vec<automations::Bot> {
        self.app.state::<automations::AppAutomations>().0.list()
    }

    fn list_workflows(&self) -> Vec<mcp::WorkflowSummary> {
        self.app
            .state::<orchestrator::AppOrchestrator>()
            .0
            .list()
            .unwrap_or_default()
            .into_iter()
            .map(|w| mcp::WorkflowSummary {
                id: w.workflow.id,
                name: w.workflow.name,
                project_path: w.workflow.project_path,
                run_state: workflow_run_state_str(w.run_state).to_string(),
                nodes: w
                    .workflow
                    .nodes
                    .into_iter()
                    .map(|n| mcp::WorkflowNodeSummary {
                        id: n.id,
                        role: n.role,
                        agent: n.agent,
                        account_id: n.account_id,
                        mode: n.mode,
                        require_approval: n.require_approval,
                        status: n.status,
                        summary: n.summary,
                        task: n.task,
                    })
                    .collect(),
                edges: w.workflow.edges,
            })
            .collect()
    }

    fn account_limits(&self, agents: &[String]) -> Vec<accounts::AccountUsage> {
        let state_dir = self.app.state::<App>().hooks.state_dir.clone();
        accounts::usage(&env::support_dir(), &env::home(), &state_dir, agents)
    }

    fn ci_status(&self, project_path: &str, pr: Option<u64>) -> Result<Vec<review::PrCheck>, String> {
        review::pr_checks(Path::new(project_path), pr).map_err(|e| e.to_string())
    }

    fn front_problems(
        &self,
        project_path: &str,
        dir: Option<&str>,
        problem_id: Option<&str>,
    ) -> Result<serde_json::Value, String> {
        let Some(front) = self.app.try_state::<front::AppFront>() else {
            return Ok(serde_json::json!({ "detected": false, "problems": [] }));
        };
        front
            .0
            .mcp_problems(Path::new(project_path), dir, problem_id)
    }

    fn front_check_changed(
        &self,
        project_path: &str,
        dir: Option<&str>,
    ) -> Result<serde_json::Value, String> {
        let front = self
            .app
            .try_state::<front::AppFront>()
            .ok_or("Front check engine is unavailable")?;
        front.0.mcp_run_changed(Path::new(project_path), dir)
    }

    fn check_changed_slot_take(&self, id: &str, owner: &str) -> Result<(), heavy::Reason> {
        if let Some(guard) = self.app.try_state::<thermal::Guard>() {
            guard.try_take_desk_test(id, owner)
        } else {
            Ok(())
        }
    }

    fn check_changed_slot_release(&self, id: &str) {
        if let Some(guard) = self.app.try_state::<thermal::Guard>() {
            guard.release_desk_test(id);
        }
    }

    fn check_changed_max_workers(&self) -> u32 {
        let smooth = layout::load(&self.app.state::<App>().layout_path).smooth;
        let cores = std::thread::available_parallelism().map_or(4, |n| n.get() as u32);
        heavy::vitest_max_workers(&smooth, cores).unwrap_or(2)
    }

    fn is_locked(&self) -> bool {
        self.app.state::<lock::Lock>().is_locked()
    }

    fn is_known_project(&self, project_path: &str) -> bool {
        let Ok(canon) = Path::new(project_path).canonicalize() else {
            return false;
        };
        if !canon.is_dir() {
            return false;
        }
        let (home, layout_path, wf_projects) = call_project_sources(&self.app);
        let allowed = known_project_paths(&home, &layout_path, wf_projects);
        allowed.iter().any(|p| {
            let Ok(pc) = p.canonicalize() else {
                return false;
            };
            if pc == canon {
                return true;
            }
            worktree_disk::roots(&pc).iter().any(|root| canon.starts_with(root))
        })
    }

    fn is_agent_installed(&self, agent: &str) -> bool {
        if agent.starts_with("api:") { return api_bots::configured(agent); }
        let layout_path = self.app.state::<App>().layout_path.clone();
        let custom = layout::load(&layout_path).agents;
        agents::list(&custom)
            .into_iter()
            .any(|a| a.id == agent && a.installed)
    }

    fn create_bot(&self, spec: automations::BotSpec) -> Result<automations::Bot, String> {
        self.app
            .state::<automations::AppAutomations>()
            .0
            .create(spec)
    }

    fn update_bot(&self, id: &str, patch: mcp::BotPatch) -> Result<automations::Bot, String> {
        self.app
            .state::<automations::AppAutomations>()
            .0
            .update_with(id, |cur| Ok(mcp::apply_bot_patch(cur, &patch)))
    }

    fn run_workflow(&self, id: &str) -> Result<(), String> {
        if self.is_locked() {
            return Err("desk is locked".into());
        }
        self.app.state::<orchestrator::AppOrchestrator>().0.run(id)
    }

    fn open_session(&self, req: mcp::OpenSessionRequest) -> Result<String, String> {
        if self.is_locked() {
            return Err("desk is locked".into());
        }
        let ask = cloud::runs::Ask {
            folder: PathBuf::from(&req.project_path),
            task: req.task.clone().unwrap_or_default(),
            model: req.model.clone(),
            effort: req.effort.clone(),
            account: req.account.clone(),
            branch_hint: None,
        };
        if let Some(slug) = open_in_cloud(&self.app, req.place, &req.agent, ask)? {
            return Ok(slug);
        }
        let live = || -> Vec<tmux::SessionInfo> {
            self.app.state::<App>().tiles(&self.app.state::<chat::Chats>()).into_iter().map(|tile| tile.info).collect()
        };
        let saved = layout::load(&self.app.state::<App>().layout_path);
        // A conversation to go on with may be open in the very session asked for, but never in one that sleeps.
        let open = if req.resume.is_none() { live() } else { Vec::new() };
        let mut instance = chat_mcp::free_instance(&open, &saved, &req.project_path, &req.agent, req.instance, 64);
        let project_dir = Path::new(&req.project_path);
        let term_has_mcp = saved.mcp_enabled && mcp::has_artifact_tools(&req.agent);
        let chat_has_mcp = saved.mcp_enabled;
        let mut extra = req
            .task
            .as_deref()
            .map(|task| agents::task_args_for_agent(&req.agent, task, Some(project_dir), term_has_mcp))
            .transpose()?;
        // The task is the last argument. A chat adds the memory of the project by itself.
        if let Some(text) = extra.as_mut().and_then(|args| args.last_mut()) {
            *text = project_memory::before_task(&self.app, project_dir, std::mem::take(text));
            *text = manager_ledger::before_subsession_task(&self.app, project_dir, std::mem::take(text));
        }
        // The task goes to what the tile will show, chat or terminal. Without the window that is not known: a task in
        // the terminal under an empty chat would look lost.
        let for_chat = match &req.task {
            Some(task) => phone_host::starts_in_chat(&self.app, &req.agent, true)
                .map_err(|miss| format!("nothing was opened, try again in a moment: {}", String::from(miss)))?
                .then(|| agents::task_text_for_agent(task, Some(project_dir), chat_has_mcp)),
            None => None,
        };
        // A task must start an agent of its own, never land in a tile that is already there.
        if let Some(task) = &mut extra {
            let tiles = self.app.state::<App>().tiles(&self.app.state::<chat::Chats>());
            if let Some(lead) = tiles.iter().find(|t| Some(&t.info.slug) == req.parent.as_ref()) {
                let (_, env) = accounts::resolve_env(&env::support_dir(), &env::home(), &req.agent, req.account.as_deref())?;
                task.splice(..0, flow::host::delegated_arguments(&req.agent, &env::home(), &env, Path::new(&lead.info.path), &req.project_path));
            }
            let open = live();
            instance = chat_mcp::free_instance(&open, &saved, &req.project_path, &req.agent, instance, 64);
            if chat_mcp::instance_taken(&open, &saved, &req.project_path, &req.agent, instance) {
                return Err("no free session slot for this agent in the project".into());
            }
        }
        let usual_effort = match &req.suggestion {
            Some(s) => s.effort.clone().unwrap_or_default(),
            None => layout::load(&self.app.state::<App>().layout_path).delegated_effort,
        };
        let usual_effort = Some(usual_effort.as_str()).filter(|effort| req.task.is_some() && !effort.is_empty());
        // In a terminal the agent gets it on start. Only these two take it there; to refuse the others over a mere
        // default would stop the work.
        let effort = if for_chat.is_some() { None } else {
            req.effort.as_deref().or(usual_effort.filter(|_| matches!(req.agent.as_str(), "claude" | "codex")))
        };
        let permission = match req.permission {
            Some(chat::Permission::Yolo) => Some("yolo"),
            // Only of a Manager: another conversation has always opened sessions with what Options say.
            Some(_) if req.parent.as_deref().is_some_and(|lead| phone_host::leads(&self.app, lead) != Some(false)) => Some("ask"),
            _ => None,
        };
        let (agent, account, opened_at) = (req.agent.clone(), req.account.clone(), chrono::Utc::now().timestamp_millis());
        let slug = open_session_selected(
            &self.app,
            req.project_path.clone(),
            req.agent,
            instance,
            None,
            req.resume,
            false,
            req.account,
            req.nesting_depth,
            tiles::View::Term,
            req.model.clone(),
            effort.map(Into::into),
            extra.as_deref().filter(|_| for_chat.is_none()).unwrap_or_default(),
            permission,
            false,
            req.task.is_some(),
            lock::Permit::Unlocked,
        )?;
        if let Some(parent) = &req.parent {
            tiles::remember_parent(&self.app.state::<App>().hooks.state_dir, &slug, Some(parent))?;
        }
        // Without a chat the task went to the terminal, where only Claude leaves a record of its limit.
        let in_terminal = extra.is_some() && for_chat.is_none() && agent == "claude";
        let start = spent::Start::watch(&format!("seschat:{slug}"));
        let mut begun = in_terminal;
        if let Some(text) = for_chat {
            use phone_window::Miss;
            begun = true;
            match phone_host::begin(&self.app, &slug, &text, req.model.as_deref(), req.effort.as_deref(), usual_effort, req.suggestion.as_ref().map(|s| s.reason.as_str()), permission) {
                Ok(()) => {}
                // The chat may have it: a second delivery would start the work twice.
                Err(Miss::Silent) => return Err(format!("session {slug} is open, but Desk's window did not confirm that it got the task; check it with read_conversation before you open another one")),
                Err(Miss::Failed(why)) => {
                    let app = self.app.state::<App>();
                    close_tile_session(&self.app, &app, slug.clone())?;
                    tiles::remember_parent(&app.hooks.state_dir, &slug, None)?;
                    return Err(format!("the task did not reach the new session, so it was closed: {why}"));
                }
            }
        }
        let auto_switch = layout::load(&self.app.state::<App>().layout_path).auto_switch_accounts;
        // When automatic account switching is enabled for chat sub-sessions, ChatStore switches the thread in-place
        // on an immediate limit error rather than killing the newly opened tile underneath it.
        if begun && (in_terminal || !auto_switch) {
            let stopped = if in_terminal { self.stopped_in_terminal(&slug, account.as_deref(), opened_at) } else { start.stopped(FIRST_MOMENTS) };
            if let Some(said) = stopped {
                let app = self.app.state::<App>();
                let closed = close_tile_session(&self.app, &app, slug.clone()).and_then(|()| tiles::remember_parent(&app.hooks.state_dir, &slug, None));
                let state = if closed.is_ok() { "it was closed" } else { "close it with close_session" };
                return Err(format!(
                    "the session did nothing: the limit of account {} stopped it at once (\"{}\"), so {state}. The task was not started and nothing else has it. {}, and repeat open_session with the same task",
                    account.as_deref().unwrap_or("(default)"), said.trim(), delegation::advice_now(Some(&agent)),
                ));
            }
        }
        // A window behind others does not look for new sessions by itself, and the lead is told about this one from there.
        let _ = self.app.emit_to("main", chat_mcp::PROJECTS_EVENT, req.project_path.clone());
        if let Some(suggestion) = &req.suggestion { delegation::remember(&slug, suggestion); }
        // Delegation goes on beside the conversation; it must not pull the person away from it.
        if extra.is_none() {
            let _ = chat_mcp::focus_session(&self.app, &slug, &req.project_path, "", "");
        }
        Ok(slug)
    }

    fn close_child_session(&self, parent: &str, slug: &str) -> Result<tiles::leftover::Folder, String> {
        if self.is_locked() {
            return Err("desk is locked".into());
        }
        close_child(&self.app, parent, slug)
    }

    fn account_for_task(&self, lead: Option<&str>, project_path: &str, agent: &str, model: &str) -> Result<Option<delegation::Payer>, String> {
        let layout = layout::load(&self.app.state::<App>().layout_path);
        delegation::payer(&layout, agent, model, &accounts_for_task(&self.app, lead, project_path))
    }

    fn suggest(&self, lead: Option<&str>, project_path: &str, agent: Option<&str>, account: Option<&str>, effort: Option<&str>, task: &str) -> Result<Option<delegation::Suggestion>, String> {
        let layout = layout::load(&self.app.state::<App>().layout_path);
        delegation::suggest(&self.app, &layout, agent, account, effort, &accounts_for_task(&self.app, lead, project_path), task)
    }

    fn fit_child_task(&self, slug: &str, task: &str) -> delegation::Fit {
        delegation::fit_session(&self.app, slug, task)
    }

    fn check_child_session(&self, parent: &str, slug: &str) -> Result<(), String> {
        own_child(&self.app, parent, slug).map(drop)
    }

    fn child_session(&self, parent: &str, slug: &str) -> Option<mcp::Child> {
        own_child(&self.app, parent, slug).ok()?;
        let tile = self.app.state::<App>().tiles(&self.app.state::<chat::Chats>()).into_iter().find(|t| t.info.slug == slug)?.info;
        // The person may have moved its chat to another account.
        let (agent, account) = phone_host::chat_agent(&self.app, slug).unwrap_or((tile.agent, Some(tile.account)));
        let adopted = self.app.state::<manager_ledger::AppLedger>().0.is_adopted(parent, slug);
        Some(mcp::Child { path: tile.path, agent, account: account.filter(|id| !id.is_empty()), adopted })
    }

    fn open_children(&self, parent: &str) -> usize {
        let app = self.app.state::<App>();
        let tiles = app.tiles(&self.app.state::<chat::Chats>());
        tiles.iter().filter(|t| tiles::parent_of(&app.hooks.state_dir, &t.info.slug).as_deref() == Some(parent)).count()
    }

    fn same_close_project(&self, a: &str, b: &str) -> bool {
        tiles::checkout::same_project(&self.app.state::<App>().hooks.state_dir, Path::new(a), Path::new(b))
    }

    fn same_project(&self, a: &str, b: &str) -> bool {
        orchestrator::same_project(Path::new(a), Path::new(b))
    }

    fn why_ask_about_account(&self, lead: &str, project_path: &str, agent: &str, account: Option<&str>, named: bool) -> Option<String> {
        let of_lead = accounts_for_task(&self.app, Some(lead), project_path)(agent).map(|(id, _)| id);
        let of_project = accounts_for_task(&self.app, None, project_path)(agent).filter(|(_, whose)| *whose == accounts::Whose::Project).map(|(id, _)| id);
        let allowed: Vec<&str> = of_lead.iter().chain(&of_project).map(String::as_str).collect();
        let free = layout::load(&self.app.state::<App>().layout_path).free_agents;
        delegation::why_ask(&accounts::list(&env::support_dir(), &env::home()), agent, account, named, &allowed, &free)
    }

    fn send_child_task(&self, parent: &str, slug: &str, task: &str, when: &str) -> Result<serde_json::Value, String> {
        if self.is_locked() {
            return Err("desk is locked".into());
        }
        let child = own_child(&self.app, parent, slug)?;
        let mcp_enabled = layout::load(&self.app.state::<App>().layout_path).mcp_enabled;
        let in_chat = self
            .app
            .state::<chat::Chats>()
            .info(&format!("{}{slug}", chat::TILE_CHAT));
        let has_mcp = mcp_enabled
            && match in_chat {
                Some((_, _, chat::Permission::Read)) => false,
                Some(_) => true,
                None => self
                    .child_session(parent, slug)
                    .is_some_and(|c| mcp::has_artifact_tools(&c.agent)),
            };
        let _ = self.app.state::<manager_ledger::AppLedger>().0.record_send_task(parent, slug, task);
        phone_host::assign_with(
            &self.app,
            slug,
            &agents::task_text_for_agent(task, Some(&child), has_mcp),
            when,
        )
    }

    fn stop_child_session(&self, parent: &str, slug: &str, clear_queue: bool) -> Result<serde_json::Value, String> {
        if self.is_locked() {
            return Err("desk is locked".into());
        }
        let _ = own_child(&self.app, parent, slug)?;
        phone_host::stop_child(&self.app, slug, clear_queue)
    }

    fn create_worktree(
        &self,
        project_path: &str,
        group: &str,
        name: &str,
    ) -> Result<PathBuf, String> {
        make_session_worktree(&self.app, Path::new(project_path), group, name)
    }

    fn wait_for_worktree(&self, slug: &str, project_path: &str, group: &str, name: &str) -> Result<String, String> {
        worktree_disk::commands::queue_worktree(slug, project_path, group, name).map(|t| t.disk)
    }

    fn projects_parent(&self) -> PathBuf {
        chat_mcp::projects_parent(&self.app)
    }

    fn create_project(&self, name: &str) -> Result<discovery::Project, String> {
        chat_mcp::create_project(&self.app, name)
    }

    fn handoff_conversation(&self, req: mcp::HandoffRequest) -> Result<mcp::HandoffResult, String> {
        chat_mcp::handoff_conversation(&self.app, req)
    }

    fn list_conversations(&self) -> Result<serde_json::Value, String> {
        phone_host::conversations(&self.app)
    }

    fn read_conversation(&self, id: &str) -> Result<serde_json::Value, String> {
        phone_host::conversation(&self.app, id)
    }

    fn focus_session(&self, slug: &str) -> Result<(), String> {
        chat_mcp::focus_session(&self.app, slug, "", "", "")?;
        phone_host::shown(&self.app, slug)
    }

    fn open_screen(&self, screen: &str) -> Result<(), String> {
        self.app.emit_to("main", "desk://open-screen", screen).map_err(|e| e.to_string())
    }

    fn notify_owner(
        &self,
        agent: &str,
        session: &str,
        title: &str,
        body: &str,
    ) -> Result<(), String> {
        let layout = layout::load(&self.app.state::<App>().layout_path);
        let path = self
            .app
            .state::<App>()
            .sessions
            .list()
            .into_iter()
            .find(|item| item.slug == session)
            .map(|item| item.path);
        let word = owner_events::Word { chat: session, what: owner_events::What::Finished, title, body, project: "" };
        owner_events::show(&self.app, word, layout::notifications_allowed(&layout, session, path.as_deref()));
        let _ = self.app.emit_to(
            "main",
            mcp::NOTIFICATION_EVENT,
            mcp::NotificationEvent {
                title: title.to_string(),
                body: body.to_string(),
                agent: agent.to_string(),
                session: session.to_string(),
            },
        );
        Ok(())
    }

    fn call_owner(
        &self,
        _agent: &str,
        _session: &str,
        chat_id: Option<&str>,
        project_path: &str,
        reason: &str,
        message: &str,
        target: Option<&str>,
    ) -> Result<serde_json::Value, String> {
        let bots = self.app.state::<automations::AppAutomations>().0.list();
        let bot_id_from_chat = chat_id.and_then(|id| id.strip_prefix("bot:").or_else(|| id.strip_prefix("bot-team:")));
        let bot = bot_id_from_chat
            .and_then(|id| bots.iter().find(|b| b.id == id))
            .or_else(|| {
                let norm = std::path::Path::new(project_path);
                bots.iter().find(|b| {
                    let ws = env::support_dir().join("automations").join(&b.id).join("workspace");
                    norm == ws
                })
            })
            .ok_or("call_owner jest dostępne z rozmowy lub uruchomienia bota Desk.")?;
        let dest_override = match target {
            None => None,
            Some("mac") => Some(agent_calls::Destination::Mac),
            Some("phone") => Some(agent_calls::Destination::Phone),
            Some("both") => Some(agent_calls::Destination::Both),
            Some(_) => return Err("Nieprawidłowy cel połączenia.".into()),
        };
        let greeting = bot_calls::on_request(&bot.spec.name, reason, message);
        let caller = bot_calls::Caller {
            id: bot.id.clone(),
            name: bot.spec.name.chars().take(80).collect(),
            agent: bot.spec.agent.clone(),
            project: bot.spec.project_path.clone(),
            run_id: None,
        };
        let (call_id, dest) = bot_calls::call_now(&self.app, caller, greeting, dest_override)?;
        let dest_name = match dest {
            agent_calls::Destination::Mac => "mac",
            agent_calls::Destination::Phone => "phone",
            agent_calls::Destination::Both => "both",
        };
        Ok(serde_json::json!({
            "ringing": true,
            "callId": call_id,
            "destination": dest_name,
            "botId": bot.id,
            "botName": bot.spec.name,
        }))
    }

    fn chat_tool(&self, chat_id: &str, tool: &str, args: &serde_json::Value) -> Result<serde_json::Value, String> {
        persistent_tools::chat_tool(&self.app, chat_id, tool, args)
    }

    fn browser_pressed(&self, chat_id: &str, args: &serde_json::Value) -> Result<browser_tool::Checked, String> {
        persistent_tools::browser_pressed(&self.app, chat_id, args)
    }

    fn browser(&self, chat_id: &str, args: &serde_json::Value, checked: &browser_tool::Checked) -> Result<serde_json::Value, String> {
        persistent_tools::browser(&self.app, chat_id, args, checked)
    }

    fn flow_tool(&self, slug: &str, project: &str, tool: &str, args: &serde_json::Value) -> Result<serde_json::Value, String> {
        flow::host::tool(&self.app, slug, project, tool, args, |path| self.is_known_project(path))
    }

    fn owner_spoke(&self, chat_id: &str) -> bool {
        self.app.state::<chat::Chats>().owner_spoke(chat_id)
    }

    fn drafted_swarm(&self, slug: &str, project: &str, id: &str, hash: &str) -> Result<flow::host::DraftedSwarm, String> {
        flow::host::drafted(&self.app, slug, project, id, hash)
    }

    fn start_swarm(&self, lead: &str, project: &Path, id: &str, hash: &str) -> Result<String, String> {
        flow::host::start_for(&self.app, lead, project, id, hash)
    }

    fn artifact_tool(&self, who: artifacts::tools::Caller, tool: &str, args: &serde_json::Value) -> Result<serde_json::Value, String> {
        if tool == project_memory::TOOL {
            return project_memory::tool(&self.app, &who, args);
        }
        if tool == project_rules::TOOL {
            return project_rules::tool(&self.app, &who, args);
        }
        artifacts::host::tool(&self.app, who, tool, args)
    }

    fn pictures_on(&self) -> bool {
        pictures::host::settings(&self.app).on
    }

    fn make_picture(&self, who: artifacts::tools::Caller, args: &serde_json::Value, stop: &dyn Fn() -> bool) -> Result<serde_json::Value, String> {
        pictures::host::tool(&self.app, who, args, stop)
    }

    fn on_approvals_changed(&self, pending: Vec<mcp::PendingApproval>) {
        let _ = self.app.emit_to("main", mcp::APPROVAL_EVENT, &pending);
        let _ = self.approvals_tx.send(pending);
    }

    fn on_action_logged(&self, entry: mcp::ActionLogEntry) {
        let _ = self.app.emit_to("main", mcp::ACTION_LOG_EVENT, entry);
    }
}

/// Which conversations the owner has in Manager mode with YOLO. Only the main window can say that one is: the other
/// windows keep a copy of it that may be old, so from them only the end of it counts.
#[tauri::command]
fn manager_chats(window: tauri::Window, mcp: State<mcp::AppMcp>, on: Vec<String>, off: Vec<String>, fresh: bool) {
    let main = window.label() == "main";
    if main && fresh { mcp.0.forget_manager_chats(); }
    for id in &off { mcp.0.manager_chat(id, false); }
    if main {
        for id in &on { mcp.0.manager_chat(id, true); }
    }
}

#[tauri::command(async)]
fn mcp_status(mcp: State<mcp::AppMcp>) -> mcp::McpStatus {
    mcp.0.status()
}

#[tauri::command(async)]
fn mcp_lazy_overview() -> mcp_proxy::LazyMcpOverview {
    mcp_proxy::overview(&env::support_dir())
}

#[tauri::command(async)]
fn mcp_lazy_set_enabled(lock: State<lock::Lock>, enabled: bool) -> Result<mcp_proxy::LazyMcpOverview, String> {
    unlocked(&lock)?;
    mcp_proxy::set_enabled(&env::support_dir(), enabled)?;
    Ok(mcp_proxy::overview(&env::support_dir()))
}

#[tauri::command(async)]
fn mcp_lazy_set_eager(lock: State<lock::Lock>, name: String, eager: bool) -> Result<mcp_proxy::LazyMcpOverview, String> {
    unlocked(&lock)?;
    mcp_proxy::set_server_eager(&env::support_dir(), &name, eager)?;
    Ok(mcp_proxy::overview(&env::support_dir()))
}

#[tauri::command]
async fn mcp_lazy_refresh(lock: State<'_, lock::Lock>, id: String) -> Result<mcp_proxy::LazyMcpServerStatus, String> {
    unlocked(&lock)?;
    tauri::async_runtime::spawn_blocking(move || mcp_proxy::probe_refresh(&env::support_dir(), &id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
fn mcp_pending_approvals(mcp: State<mcp::AppMcp>) -> Vec<mcp::PendingApproval> {
    mcp.0.pending_approvals()
}

/// The list of the owner learns how it ended: the tool itself only takes the request away.
fn answer_tool(app: &AppHandle, mcp: &mcp::McpEngine, id: &str, allow: bool, from: &str) -> Result<(), String> {
    mcp.answer_approval(id, allow, from)?;
    inbox::tool_answered(app, id, allow);
    Ok(())
}

#[tauri::command]
fn mcp_answer_approval(
    app: AppHandle,
    mcp: State<mcp::AppMcp>,
    lock: State<lock::Lock>,
    id: String,
    allow: bool,
) -> Result<(), String> {
    unlocked(&lock)?;
    answer_tool(&app, &mcp.0, &id, allow, "desktop")
}

#[tauri::command(async)]
fn mcp_action_log(mcp: State<mcp::AppMcp>, limit: Option<u32>) -> Vec<mcp::ActionLogEntry> {
    mcp.0.action_log(limit.unwrap_or(100) as usize)
}

#[tauri::command(async)]
fn mcp_plan(mcp: State<mcp::AppMcp>, project_path: Option<String>) -> Vec<mcp::PlanItem> {
    mcp.0.plan_items(project_path.as_deref())
}

// --- Local 24/7 guardian (guardian/) ---

struct DesktopGuardianHost {
    app: AppHandle,
}

impl DesktopGuardianHost {
    fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl guardian::GuardianHost for DesktopGuardianHost {
    fn is_locked(&self) -> bool {
        self.app.state::<lock::Lock>().is_locked()
    }

    fn account_limits(&self) -> Vec<accounts::AccountUsage> {
        let state_dir = self.app.state::<App>().hooks.state_dir.clone();
        let agents = ["claude".to_string(), "codex".to_string(), "gemini".to_string()];
        accounts::usage(&env::support_dir(), &env::home(), &state_dir, &agents)
    }

    fn capture_session_tail(&self, slug: &str, lines: u32) -> Option<String> {
        self.app.state::<App>().sessions.capture(slug, lines).ok()
    }

    fn default_project_path(&self) -> String {
        self.app
            .state::<App>()
            .sessions
            .list()
            .into_iter()
            .next()
            .map(|s| s.path)
            .unwrap_or_default()
    }

    fn mcp_engine(&self) -> Option<Arc<mcp::McpEngine>> {
        self.app.try_state::<mcp::AppMcp>().map(|m| m.0.clone())
    }

    fn on_alert(&self, alert: guardian::GuardianAlert) {
        let _ = self.app.emit_to("main", guardian::ALERT_EVENT, &alert);
        let notify_enabled = self
            .app
            .try_state::<App>()
            .is_some_and(|a| layout::load(&a.layout_path).notifications);
        // An account near its limit or a line of a log belongs to no session.
        let session = owner_events::is_session(&self.app, &alert.slug);
        let what = alert.what(session);
        // The list has the request or the failure of this session itself, and counts it once.
        if evening::is_silent(&self.app) && what.waits() && inbox::waits(&self.app, &alert.slug) {
            return;
        }
        let word = owner_events::Word {
            chat: if session { &alert.slug } else { "guardian:" },
            what,
            title: tr!("Strażnik Desku", "Desk Guardian"),
            body: &alert.reason_pl,
            project: "",
        };
        owner_events::show(&self.app, word, notify_enabled);
    }

    fn on_status_changed(&self, status: guardian::GuardianStatus) {
        let _ = self.app.emit_to("main", guardian::STATUS_EVENT, &status);
    }

    fn on_download(&self, event: guardian::model::DownloadEvent) {
        let _ = self.app.emit_to("main", guardian::DOWNLOAD_EVENT, &event);
    }
}

/// Git repos under ~ (3 levels) plus projects from ~/.claude/projects and
/// hand-added folders. Read-only and local; runs off the main thread.
#[tauri::command]
async fn list_projects(app: State<'_, App>, extra: Vec<String>) -> Result<Vec<discovery::Project>, String> {
    let hidden = layout::load(&app.layout_path).hidden_projects;
    let home = env::home();
    let projects = tauri::async_runtime::spawn_blocking(move || {
        discovery::discover(&discovery::DiscoverOptions {
            claude_projects_dir: home.join(".claude/projects"),
            home,
            max_depth: 3,
            extra: extra.into_iter().map(PathBuf::from).collect(),
        })
    })
    .await
    .unwrap_or_default();
    Ok(projects
        .into_iter()
        .filter(|project| !hidden.iter().any(|path| path == &project.path || project.worktree_of.as_ref() == Some(path)))
        .collect())
}

pub(crate) fn call_project_sources(app: &AppHandle) -> (PathBuf, PathBuf, Vec<String>) {
    let layout_path = app.state::<App>().layout_path.clone();
    let workflow_projects = app
        .state::<orchestrator::AppOrchestrator>()
        .0
        .list()
        .unwrap_or_default() // An unreadable workflow store grants no extra call roots.
        .into_iter()
        .map(|w| w.workflow.project_path)
        .collect();
    (env::home(), layout_path, workflow_projects)
}

pub(crate) fn open_session_paths(app: &AppHandle) -> Vec<PathBuf> {
    app.state::<App>()
        .sessions
        .list()
        .into_iter()
        .map(|s| PathBuf::from(s.path))
        .collect()
}

pub(crate) fn known_project_paths(
    home: &Path,
    layout_path: &Path,
    workflow_projects: Vec<String>,
) -> Vec<PathBuf> {
    let extra = layout::load(layout_path).extra_folders;
    let mut paths: Vec<PathBuf> = discovery::discover(&discovery::DiscoverOptions {
        claude_projects_dir: home.join(".claude/projects"),
        home: home.to_path_buf(),
        max_depth: 3,
        extra: extra.into_iter().map(PathBuf::from).collect(),
    })
    .into_iter()
    .map(|p| PathBuf::from(p.path))
    .collect();
    for wp in workflow_projects {
        if let Ok(canon) = Path::new(&wp).canonicalize().map(discovery::strip_verbatim_on_windows)
            && canon.is_dir()
            && !paths.contains(&canon)
        {
            paths.push(canon);
        }
    }
    paths
}

/// While locked only Edit remains: no Hide, Minimize, Full Screen or Quit
/// that could take the window off screen.
pub fn menu(app: &AppHandle, locked: bool) -> tauri::Result<Menu<tauri::Wry>> {
    if locked {
        let edit =
            Submenu::with_items(app, "Edit", true, &[&PredefinedMenuItem::copy(app, None)?])?;
        return Menu::with_items(app, &[&edit]);
    }
    // No "Close Window" (⌘W toggles the preview). Edit includes Undo/Redo/Select All so
    // standard macOS shortcuts work in native browser pages, address bars and inputs;
    // terminals intercept ⌘A (term.selectAll) and ⌘Z/⇧⌘Z in liveTerminal.ts so they
    // never act on Desk's outer DOM.
    let app_menu = Submenu::with_items(
        app,
        "desk",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            // No ⌘Q: that puts a session to sleep (see mac_keys.rs).
            &MenuItem::with_id(app, "quit", "Quit desk", true, None::<&str>)?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    let built = Menu::with_items(app, &[&app_menu, &edit, &window])?;
    #[cfg(target_os = "macos")]
    fix_mac_redo_shortcut(app);
    Ok(built)
}

/// muda sets `PredefinedMenuItem::redo` with lowercase `"z"` + Command|Shift, which fails to
/// match real macOS Cmd+Shift+Z `NSEvent`s (`charactersIgnoringModifiers == "Z"`).
/// Patch the live `NSMenuItem` to uppercase `"Z"` on the next main-loop turn after Tauri installs `NSApp.mainMenu`.
#[cfg(target_os = "macos")]
pub(crate) fn fix_mac_redo_shortcut(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = app.run_on_main_thread(|| {
            use objc2::rc::Retained;
            use objc2::runtime::AnyObject;
            use objc2::{class, msg_send, sel};
            use objc2_app_kit::NSEventModifierFlags;
            use objc2_foundation::NSString;
            unsafe {
                let ns_app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
                let Some(main_menu): Option<Retained<AnyObject>> = msg_send![&*ns_app, mainMenu] else { return };
                let top_items: Retained<AnyObject> = msg_send![&*main_menu, itemArray];
                let top_count: usize = msg_send![&*top_items, count];
                for i in 0..top_count {
                    let top: Retained<AnyObject> = msg_send![&*top_items, objectAtIndex: i];
                    let Some(sub): Option<Retained<AnyObject>> = msg_send![&*top, submenu] else { continue };
                    let sub_items: Retained<AnyObject> = msg_send![&*sub, itemArray];
                    let sub_count: usize = msg_send![&*sub_items, count];
                    for j in 0..sub_count {
                        let item: Retained<AnyObject> = msg_send![&*sub_items, objectAtIndex: j];
                        let action: Option<objc2::runtime::Sel> = msg_send![&*item, action];
                        if action == Some(sel!(redo:)) {
                            let _: () = msg_send![&*item, setKeyEquivalent: &*NSString::from_str("Z")];
                            let mask = NSEventModifierFlags::Command | NSEventModifierFlags::Shift;
                            let _: () = msg_send![&*item, setKeyEquivalentModifierMask: mask];
                        }
                    }
                }
            }
        });
    });
}

/// Does Desk's page start now? The window of a single session shows the same app
/// beside it, and must not end what goes on in it.
fn begins_anew(label: &str, load: PageLoadEvent) -> bool {
    label == "main" && load == PageLoadEvent::Started
}

/// After a crash or a reload nobody ends any more what the last page has begun:
/// a Live session, a recording, the work that the bar shows.
fn page_started(app: &AppHandle) {
    page_gone(app);
    freefall::page_started(app);
}

/// Also when Desk's window is closed for good while one of a single session
/// keeps Desk running.
fn page_gone(app: &AppHandle) {
    owner_events::page_gone();
    let _ = screen::guard::live_guard(app.clone(), screen::guard::Live::Off);
    #[cfg(feature = "voice")]
    voice::forget_page(app);
}

#[test]
fn only_a_new_page_of_desk_ends_what_the_last_one_has_begun() {
    assert!(begins_anew("main", PageLoadEvent::Started));
    assert!(!begins_anew("main", PageLoadEvent::Finished), "by then it has begun something itself");
    for other in ["session-chat-1", "preview", "freefall", "freefall-marks"] {
        assert!(!begins_anew(other, PageLoadEvent::Started), "{other}");
    }
}

/// One expansion only: it embeds Info.plist, which may be defined once.
fn context<R: tauri::Runtime>() -> tauri::Context<R> {
    let ctx: tauri::Context<R> = tauri::generate_context!();
    #[cfg(target_os = "macos")]
    let ctx = {
        let mut ctx = ctx;
        // Finder paths must be captured during NSDraggingInfo, before the
        // pasteboard disappears. Desk arranges tiles with pointer events.
        if let Some(main) = ctx.config_mut().app.windows.iter_mut().find(|w| w.label == "main") {
            main.drag_drop_enabled = true;
        }
        ctx
    };
    ctx
}

/// Desk ends: its agents, helpers and pages end with it, and what the next start needs is written down.
/// On Windows the updater calls it too, because it ends the process without `RunEvent::Exit`.
pub(crate) fn end_work(handle: &AppHandle) {
    one_copy::leaving();
    native_browser::persist_session_cookies_on_exit();
    handle.state::<agent_browser::AgentBrowser>().shutdown();
    agent_calls::talk::hang_up_all(handle);
    #[cfg(feature = "voice")]
    voice::shutdown(handle);
    if let Some(mcp) = handle.try_state::<mcp::AppMcp>() {
        mcp.0.shutdown();
    }
    if let Some(guardian) = handle.try_state::<guardian::AppGuardian>() {
        guardian.0.shutdown();
    }
    if let Some(front) = handle.try_state::<front::AppFront>() {
        front.0.shutdown();
    }
    handle
        .state::<DockerLogs>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .1
        .clear();
    // Before the chats end: nothing may stay frozen, slowed or with loud fans.
    let sessions: Vec<u32> = handle.state::<App>().sessions.pids().into_iter().map(|(_, pid)| pid).collect();
    handle.state::<thermal::Guard>().shutdown(&sessions);
    // Fallback checkpoint for any still-running chats before shutting them down.
    after_update::record_running_on_exit(handle);
    if let Some(history) = handle.try_state::<chat_history::ChatHistory>() {
        let _ = history.flush_index();
    }
    handle.state::<chat::Chats>().shutdown();
    // One last snapshot while tmux still answers, then detach every
    // tile; tmux sessions keep running, native ones end.
    save_restore_snapshots(handle, false);
    handle.state::<App>().sessions.shutdown();
    // Sleep goes back to normal (the lid watchdog also notices desk is gone).
    handle.state::<AppCoffee>().0.shutdown();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let ctx = context();
    env::configure_from_identifier(&ctx.config().identifier);
    if !one_copy::first(&env::support_dir()) {
        return;
    }
    env::init();
    let builder = tauri::Builder::default()
        .on_permission_request(|webview, kind| {
            if matches!(
                kind,
                tauri::webview::PermissionKind::Camera | tauri::webview::PermissionKind::Microphone
            ) {
                gesture_environment::camera_permission(webview.label(), webview.url().ok().as_ref())
            } else {
                tauri::webview::PermissionResponse::Default
            }
        })
        .on_page_load(|webview, load| {
            // Desk's own page of a window has the name of the window. A native page in it has another one.
            if load.event() == PageLoadEvent::Started && webview.label() == webview.window().label() {
                stage::page_started(webview.app_handle(), webview.label());
            }
            if begins_anew(webview.label(), load.event()) {
                page_started(webview.app_handle());
            }
        })
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        // The system clipboard for the terminals: the webview refuses script
        // writes (OSC 52 from tmux) and reads outside a click.
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .register_uri_scheme_protocol(preview::SCHEME, |_ctx, req| preview::serve(&req))
        .plugin(artifacts::page::plugin())
        .register_uri_scheme_protocol(artifacts::page::SCHEME, |ctx, req| artifacts::host::serve(ctx.app_handle(), ctx.webview_label(), req.uri().path()));
    // A menu only on macOS: on Windows and Linux it is a bar in the window whose
    // Edit > Copy (Ctrl+C) would take Ctrl+C away from the terminals.
    let builder = if cfg!(target_os = "macos") {
        builder.menu(|app| menu(app, false)).on_menu_event(|app, event| {
            if event.id() == "quit" {
                if app.state::<lock::Lock>().is_locked() {
                    return;
                }
                let state = app.state::<App>();
                let chats = app.state::<chat::Chats>();
                if should_confirm_quit(state.sessions.persistent(), state.tiles(&chats).len(), unsaved_files())
                    && let Some(w) = crate::main_window(app)
                {
                    show_quit_dialog(&w);
                    return;
                }
                artifacts::host::quit(app);
            }
        })
    } else {
        builder
    };
    builder
        .setup(|app| {
            gesture_environment::install(app.handle());
            let support = env::support_dir();
            stall::watch(app.handle());
            // Before anything can make a worktree or look at a session on that disk.
            worktree_disk::init(&support);
            let sessions = backend::Backend::new(app.handle(), &support)?;
            let layout_path = layout::desk2_path(&support);
            let saved = layout::load_for_startup(&support)?;
            i18n::set(&saved.language);
            let ids: Vec<String> = agents::list(&saved.agents)
                .into_iter()
                .map(|a| a.id)
                .collect();
            sessions.prepare_startup(&ids, saved.tmux_menu, !env::is_dev());
            let hooks = hooks::install(&support)?;
            brake::desk::start(app.handle(), &support, &saved);
            let own = app.handle().clone();
            let _ = std::thread::Builder::new().name("skills-same".into()).spawn(move || {
                install_builtin_skills();
                keep_skills_same(own);
            });
            let beat = app.handle().clone();
            hooks::start_heartbeat(hooks.state_dir.clone(), move || {
                // Hooks wait for the phone only when it can actually answer.
                let unlocked = beat.try_state::<lock::Lock>().is_some_and(|l| !l.is_locked());
                unlocked
                    && beat
                        .try_state::<remote::RemoteState>()
                        // Connected, and allowed to answer (remote.rs refuses answers
                        // from a device without terminal access).
                        .is_some_and(|r| {
                            r.devices().iter().any(|d| d.route.is_some() && d.device.terminal_access)
                        })
            });
            app.manage(remarks::Remarks::load(&env::support_dir()));
            app.manage(inbox::Inbox::new(env::support_dir().join("inbox.json")));
            mac_notices::setup(app.handle());
            let watcher = state_watch::watch(app.handle().clone(), &hooks.state_dir).ok();
            app.manage(lock::Lock::in_dir(&env::support_dir()));
            app.manage(restore::Saver::new(&support));
            app.manage(chat::Chats::load(&support));
            app.manage(chat_history::ChatHistory::new(&support));
            app.manage(chat_history::ChatHistoryFlush::default());
            app.manage(after_update::AfterUpdate::default());
            #[cfg(debug_assertions)]
            after_update::rehearse(app.handle());
            {
                let handle = app.handle().clone();
                app.manage(persistent::Persistent::new(
                    persistent_tools::dir(),
                    Box::new(move |chat_id, status| {
                        let _ = handle.emit_to("main", "chat://event", serde_json::json!({"chatId": chat_id, "type": "persistent", "status": status}));
                    }),
                ));
                app.manage(local_worker::LocalWorker::load(&env::support_dir()));
            }
            app.manage(mirror::Mirrors::default());
            let orch = orchestrator::Orchestrator::new(
                std::sync::Arc::new(orchestrator::TauriHost::new(app.handle().clone())),
                support.join("workflows.json"),
            );
            orch.set_policy(orchestrator::OrchPolicy {
                leader_agent: saved.leader_agent.clone(),
                nest_limit: saved.nest_limit,
                auto_close_workers: saved.auto_close_workers,
                coord_approve: saved.coord_approve,
            });
            app.manage(orchestrator::AppOrchestrator(orch));
            app.manage(manager::Gates::default());
            {
                // Watchdog: a step that shows no sign of life is handed to another agent.
                let watched = app.state::<orchestrator::AppOrchestrator>().0.clone();
                let _ = std::thread::Builder::new().name("manager-watchdog".into()).spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_secs(30));
                    watched.tick(std::time::Instant::now(), orchestrator::STALL_AFTER);
                });
            }
            app.manage(DockerLogs::default());
            let browser = agent_browser::AgentBrowser::default();
            browser.restore(support.clone(), saved.browser.clone());
            app.manage(browser);
            stage::watch(app.handle().clone());
            #[cfg(target_os = "macos")]
            let mac_keys_map = mac_keys::install(app.handle(), saved.keys.clone());
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let pubkey = update::configured_pubkey(app.handle());
                let endpoints = update::configured_endpoints(app.handle());
                if update::updater_availability(&pubkey, update::signing_secret_missing())
                    .is_available()
                    && update::pin_configured_endpoints(&endpoints).is_ok()
                {
                    app.handle().plugin(
                        tauri_plugin_updater::Builder::new()
                            .default_version_comparator(|current, remote| {
                                update::is_newer_version(
                                    &current.to_string(),
                                    &remote.version.to_string(),
                                )
                            })
                            .build(),
                    )?;
                }
            }
            if let Some(w) = crate::main_window(app) {
                #[cfg(target_os = "linux")]
                linux_webview::prepare_window(&w);
                if env::is_dev() {
                    let _ = w.set_title(env::DEV_PRODUCT_NAME);
                }
                #[cfg(windows)]
                window_place::start(&w, &window_place::file(&support), saved.win_place);
                #[cfg(not(windows))]
                if window_place::should_remember(saved.win_place) {
                    window_place::restore(&w, &window_place::file(&support));
                }
            }
            app.manage(AppCoffee(coffee::Coffee::new(&support)));
            // Before the phones and the calls: they ask it.
            app.manage(evening::Evening::new(&support));
            let cloud = Arc::new(cloud::Runtime::load(support.clone()));
            cloud.register_provider(Arc::new(cloud::claude::ClaudeCloud::new(support.clone(), env::home())));
            app.manage(AppCloud(cloud));
            app.manage(cpu::Monitor::default());
            app.manage(thermal::Guard::new(
                thermal::Mode::parse(&saved.thermal_mode),
                saved.thermal_limit,
                saved.fan_steps.clone(),
                thermal::StepDown::new(saved.fan_margin, saved.fan_wait),
                thermal::emergency_limit(saved.emergency_on, saved.emergency_at),
                &support,
            ));
            app.state::<thermal::Guard>().set_smooth(saved.smooth.clone());
            coffee::spawn_guard(app.handle().clone());
            app.manage(App {
                sessions,
                hooks,
                layout_path: layout_path.clone(),
                prompt_editor: prompt_ai::install(&support).ok(),
                tmux_menu: AtomicBool::new(saved.tmux_menu),
                win_place: AtomicBool::new(saved.win_place),
                open_lock: Mutex::default(),
                said: Default::default(),
                #[cfg(target_os = "macos")]
                mac_keys_map,
                _watcher: Mutex::new(watcher),
            });
            terminal_state::watch(app.handle().clone());
            let own = app.handle().clone();
            app.state::<AppCloud>().0.watch(Arc::new(move |service, account| cloud_limits(&own, service, account)));
            // Snapshots of every live session, for a restart that takes tmux.
            let snapshotter = app.handle().clone();
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(20));
                    save_restore_snapshots(&snapshotter, true);
                }
            });
            let remote_handle = app.handle().clone();
            let own = app.handle().clone();
            let reader = thermal::spawn(move |reading| {
                own.state::<cpu::Monitor>().add(reading.celsius);
                let guard = own.state::<thermal::Guard>();
                guard.stand_by(thermal::classic_runs());
                let pids = |all: Vec<cpu::Root>| all.into_iter().map(|(_, pid)| pid).collect();
                let roots = || thermal::Roots {
                    sessions: pids(own.state::<App>().sessions.pids()),
                    chats: pids(own.state::<chat::Chats>().pids()),
                };
                guard.tick(reading, roots);
            });
            let guard = app.state::<thermal::Guard>();
            guard.read_by(reader);
            let own = app.handle().clone();
            guard.spawn_work(move || own.state::<thermal::Guard>().step_work(own.state::<cpu::Monitor>().busy(), || work_roots(&own.state::<App>(), &own.state::<chat::Chats>())));
            let own = app.handle().clone();
            shells::here().follow(move || own.state::<App>().sessions.pids());
            app.manage(remote::PendingCalls::default());
            app.manage(ServeTunnels::default());
            app.manage(peer::client::Peers::new(&support));
            app.manage(remote::RemoteState::new(
                &support,
                Arc::new(AppBridge::new(app.handle().clone())),
                Box::new(move |devices| {
                    let _ = remote_handle.emit("remote://status", devices);
                }),
            ));
            let resume_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let remote = resume_handle.state::<remote::RemoteState>();
                // Right after login the network may not be there yet.
                if remote.resumes() {
                    while !remote.resume().await {
                        tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                    }
                }
            });
            let push_handle = app.handle().clone();
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    owner_events::look_again(&push_handle, &push_handle.state::<App>().hooks.state_dir);
                    inbox::look(&push_handle);
                    if let Some(remote) = push_handle.try_state::<remote::RemoteState>() {
                        let _ = remote.poll_push(&remote_delivery::HttpSender);
                    }
                }
            });
            agent_calls::setup(app.handle(), &support);
            let engine = automations::start(app.handle(), &support, &saved);
            forget_deleted_bots(app.handle(), &engine);
            app.manage(automations::AppAutomations(engine));
            let mcp_engine = mcp::McpEngine::new(
                support.clone(),
                Arc::new(DesktopMcpHost::new(app.handle().clone())),
                saved.mcp_enabled,
                saved.mcp_daily_limit,
            );
            mcp_engine.set_orchestration_policy(orchestrator::OrchPolicy {
                leader_agent: saved.leader_agent.clone(),
                nest_limit: saved.nest_limit,
                auto_close_workers: saved.auto_close_workers,
                coord_approve: false,
            });
            mcp_engine.set_manager_yolo(saved.manager_yolo);
            mcp_engine.cleanup_stale_files();
            let _ = temp_chat::sweep_expired(
                &support,
                &env::home(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0),
                temp_chat::DEFAULT_TTL_MS,
            );
            match mcp_engine.bind_loopback() {
                Ok((listener, _port)) => {
                    let srv = mcp_engine.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(e) = srv.serve(listener).await {
                            eprintln!("mcp server stopped: {e}");
                        }
                    });
                }
                Err(e) => {
                    eprintln!("mcp server disabled: {e}");
                    mcp_engine.record_bind_error(e);
                }
            }
            let reap_engine = mcp_engine.clone();
            let reap_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                    let live: std::collections::BTreeSet<String> = reap_handle
                        .state::<App>()
                        .sessions
                        .list()
                        .into_iter()
                        .map(|s| s.slug)
                        .collect();
                    reap_engine.reconcile_live_sessions(&live);
                }
            });
            app.manage(mcp::AppMcp(mcp_engine));
            // After the sessions and the tools they get.
            flow::host::setup(app.handle(), &support);
            // Asks all of them whether anybody works.
            evening::watch(app.handle());
            ci_return::start(app.handle(), &support);
            artifacts::host::setup(app.handle(), &support);
            pictures::host::setup(app.handle(), &support);
            front::setup(app.handle(), &support);
            rejected::setup(app.handle(), &support);
            chat_secrets::setup(app.handle(), &support);
            screen::narration::setup(&support);
            project_memory::setup(app.handle(), &support);
            manager_ledger::setup(app.handle(), &support);
            project_rules::setup(app.handle(), &support);
            let mut disabled_guardian = saved.guardian.clone();
            disabled_guardian.enabled = false;
            app.manage(guardian::AppGuardian(guardian::Guardian::new(
                support.clone(),
                disabled_guardian,
                Arc::new(DesktopGuardianHost::new(app.handle().clone())),
            )));
            accounts::browser_mcp::cleanup_legacy_global_claude_entries(&env::home());
            app.manage(computer::Controller::default());
            app.manage(local_grounder::LocalGrounder::default());
            computer::layout_changed(app.handle(), &saved);
            app.manage(dropdown::Dropdown::new(layout_path));
            // Taken by another app: desk still starts, Options shows why.
            if let Err(e) = dropdown::apply(app.handle()) {
                eprintln!("dropdown: {e}");
            }
            freefall::setup(app.handle());
            worktree_disk::guard::watch(app.handle());
            #[cfg(feature = "voice")]
            voice::setup(app.handle(), &support);
            one_copy::listen(app.handle(), &support);
            Ok(())
        })
        .invoke_handler(stall::timed(tauri::generate_handler![
            stall::stall_note,
            api_bots::api_bots_snapshot,
            api_bots::api_bots_save,
            api_bots::api_bots_add_key,
            api_bots::api_bots_web_settings,
            api_bots::api_bots_web_complete,
            api_bots::api_bots_web_open,
            api_bots::api_bots_fallback,

            bootstrap,
            tmux_available,
            changelog_text,
            onboarding_status,
            onboarding_mark_shown,
            onboarding_save,
            onboarding_import_legacy,
            full_disk_access,
            phone_window::phone_answer,
            evening::evening_view,
            evening::evening_start,
            evening::evening_end,
            evening::evening_account,
            evening::evening_moved,
            ci_return::ci_return_view,
            ci_return::ci_return_set,
            ci_return::ci_return_stop,
            front::front_detect,
            front::front_state,
            front::front_allow,
            front::front_run,
            front::front_stop,
            front::front_keep,
            front::front_shot,
            front::front_fix,
            front::front_fix_start,
            front::front_prepare_mocks,
            rejected::rejected_list,
            rejected::rejected_add,
            rejected::rejected_remove,
            chat_secrets::chat_secret_create,
            chat_secrets::chat_secret_revoke,
            chat_secrets::chat_secret_status,
            manager_ledger::manager_ledger_view,
            manager_ledger::manager_rule_add,
            manager_ledger::manager_rule_remove,
            adopt_session_to_manager,
            detach_session_from_manager,
            project_memory::project_memory_view,
            project_memory::project_memory_check,
            project_memory::project_memory_save,
            project_memory::project_memory_remove,
            project_memory::project_memory_reject,
            project_memory::project_memory_undo,
            project_memory::project_memory_enable,
            project_memory::project_memory_suggest,
            project_memory::project_memory_import,
            project_rules::project_rules_view,
            project_rules::project_rules_save,
            project_rules::project_rules_toggle,
            project_rules::project_rules_remove,
            project_rules::project_rules_approve,
            project_rules::project_rules_reject,
            child_commits,
            tile_views,
            chat::background::background_view,
            chat::background::background_busy,
            chat::background::background_lines,
            chat::background::background_stop,
            chat::background::background_forget,
            session_cleanup::sessions_cleanup_preview,
            session_cleanup::sessions_cleanup_run,
            owner_events::owner_event,
            owner_events::owner_looks,
            owner_events::owner_settled,
            conflicts::conflict_ignore_in_turn,
            inbox::inbox_view,
            inbox::inbox_act,
            mac_notices::open_notification_settings,
            autocorrect::autocorrect,
            bot_calls::bot_call_live,
            bot_calls::bot_call_check_ring,
            bot_calls::bot_call_progress,
            onboarding_open_permission,
            #[cfg(feature = "voice")]
            voice::model::voice_model_status,
            #[cfg(feature = "voice")]
            voice::model::voice_model_download,
            #[cfg(feature = "voice")]
            voice::model::voice_model_cancel,
            #[cfg(feature = "voice")]
            voice::model::voice_remove_legacy_models,
            #[cfg(feature = "voice")]
            voice::stt::voice_retry_last,
            #[cfg(feature = "voice")]
            voice::user_words::dictation_words_get,
            #[cfg(feature = "voice")]
            voice::user_words::dictation_words_add,
            #[cfg(feature = "voice")]
            voice::user_words::dictation_words_update,
            #[cfg(feature = "voice")]
            voice::user_words::dictation_words_delete,
            #[cfg(feature = "voice")]
            voice::user_words::dictation_words_set_learning,
            #[cfg(feature = "voice")]
            voice::user_words::dictation_words_promote_candidate,
            #[cfg(feature = "voice")]
            voice::user_words::dictation_words_reject_candidate,
            #[cfg(feature = "voice")]
            voice::user_words::dictation_words_clear_blacklist,
            #[cfg(feature = "voice")]
            voice::user_words::dictation_words_observe_edit,
            voice::voice_open_mic_settings,
            #[cfg(feature = "voice")]
            voice::voice_start,
            #[cfg(feature = "voice")]
            voice::voice_stop,
            #[cfg(feature = "voice")]
            voice::tts::voice_speak,
            #[cfg(feature = "voice")]
            voice::tts::voice_speak_stop,
            #[cfg(feature = "voice")]
            voice::tts::voice_tts_retry,
            #[cfg(feature = "voice")]
            voice::tts::voice_call_start,
            #[cfg(feature = "voice")]
            voice::shortcuts::voice_shortcut,
            #[cfg(feature = "voice")]
            voice::shortcuts::voice_set_shortcut,
            #[cfg(feature = "voice")]
            voice::live::voice_engine_status,
            #[cfg(feature = "voice")]
            voice::live::voice_engine_set,
            #[cfg(feature = "voice")]
            voice::live::voice_engine_set_key,
            #[cfg(feature = "voice")]
            voice::live::voice_engine_clear_key,
            #[cfg(feature = "voice")]
            voice::live::voice_live_start,
            #[cfg(feature = "voice")]
            voice::live::voice_live_stop,
            #[cfg(feature = "voice")]
            voice::live::voice_live_text,
            computer::computer_status,
            computer::computer_permissions,
            computer::computer_answer,
            computer::computer_pause,
            computer::computer_resume,
            computer::computer_request,
            computer::computer_permission_settings,
            computer::computer_undo_list,
            computer::computer_undo_step,
            computer::computer_undo_to,
            computer::computer_undo_all,
            voice::transcription::transcription_status,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_settings,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_set_settings,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_accept_privacy,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_start,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_pause,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_resume,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_stop,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_list,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_get,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_rename_speaker,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_update_title,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_set_task_status,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_summarize,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_ask,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_save_to_project,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_append_note,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_create_plan_task,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_send_phone,
            #[cfg(feature = "voice")]
            voice::transcription::transcription_delete,
            screen::screen_ax,
            screen::screen_front,
            screen::screen_window_at,
            gesture_environment::gesture_environment,
            gesture_environment::open_camera_settings,
            screen::screen_ocr,
            screen::screen_permissions,
            screen::screen_move,
            screen::screen_click,
            screen::screen_window_box,
            screen::quick::screen_under,
            screen::screen_draw,
            screen::screen_scroll,
            screen::screen_capture,
            remarks::remarks_list,
            remarks::remarks_remove,
            remarks::remarks_take,
            remarks::remarks_settle,
            remarks::remarks_detach,
            remarks::remarks_live,
            remarks::remarks_heard,
            screen::screen_type,
            screen::screen_dictate_insert,
            screen::screen_key,
            screen::screen_activity,
            screen::screen_open_app,
            screen::quick::screen_quick_plan,
            screen::quick::screen_quick_run,
            screen::quick::screen_quick_numbers,
            screen::quick::screen_quick_pick,
            screen::quick::screen_quick_look,
            screen::quick::screen_risk,
            screen::replay::replay_list,
            screen::replay::replay_get,
            screen::replay::replay_save,
            screen::replay::replay_delete,
            screen::replay::replay_record_start,
            screen::replay::replay_record_stop,
            screen::replay::replay_record_state,
            screen::replay::replay_play_start,
            screen::replay::replay_play_continue,
            screen::replay::replay_play_stop,
            screen::replay::replay_agent_draft,
            screen::replay::replay_browser_controls,
            screen::replay::replay_open_browser_tab,
            screen::narration::narration_sources,
            screen::narration::narration_start,
            screen::narration::narration_stop,
            screen::narration::narration_drop_frame,
            screen::narration::narration_discard,
            screen::narration::narration_open_screen_settings,
            screen::screen_ground_target,
            screen::guard::live_guard,
            call_pending_dismiss,
            agent_calls::agent_calls_status,
            agent_calls::agent_calls_save,
            agent_calls::agent_calls_test,
            agent_calls::agent_call_finish,
            agent_calls::agent_call_answer,
            agent_calls::agent_call_say,
            agent_calls::agent_call_end,
            agent_calls::talk::agent_call_talk,
            agent_calls::talk::agent_call_mute,
            remote_start,
            remote_stop,
            remote_status,
            remote_pairing,
            remote_link,
            remote_link_answer,
            peer::client::peers_list,
            peer::client::peers_pair,
            peer::client::peers_pair_wait,
            peer::client::peers_pair_stop,
            peer::client::peers_forget,
            peer::client::peers_look,
            peer::client::peers_ask,
            peer::client::peers_send_file,
            peer::client::peers_hold,
            peer::client::peers_tell,
            remote_devices,
            remote_revoke,
            remote_set_terminal_access,
            remote_set_rights,
            remote_push_settings,
            remote_set_push_settings,
            remote_set_push_device,
            remote_set_push_channel,
            remote_test_push,
            remote_tailscale_status,
            remote_add_host,
            remote_remove_host,
            remote_test_host,
            remote_ssh_command,
            serve_hosts,
            serve_probe,
            serve_add,
            serve_update,
            serve_remove,
            serve_sessions,
            serve_new_session,
            serve_attach_command,
            serve_open_web,
            remote_settings,
            set_remote_settings,
            cloudflared_status,
            cloudflared_start,
            cloudflared_stop,
            prompt_ai_vpn,
            set_prompt_ai_vpn,
            open_session,
            set_tile_view,
            kill_session, reopen_session, place_session, conversation_tile, tile_conversations, manager_chats,
            restore_pending,
            restore_screen,
            restore_resume,
            restore_discard,
            pty_attach,
            pty_write,
            pty_resize,
            pty_close,
            pty_capture_restore,
            save_layout,
            call_voice_status,
            call_voice_timings,
            tile_info,
            git_branches,
            lens_try,
            file_panel_snapshot,
            file_panel_read,
            file_panel_diff,
            file_panel_external,
            file_panel_preview,
            file_panel_close,
            project_files,
            project_dir,
            search_files,
            reveal_path,
            open_in_terminal,
            open_folder_in_editor,
            open_session_window,
            browser_name,
            agent_browser::agent_browser_status,
            agent_browser::agent_browser_apply,
            agent_browser::agent_browser_import_cookies,
            agent_browser::agent_browser_import_profiles,
            agent_browser::agent_browser_import_folder,
            agent_browser::agent_browser_open_fda,
            agent_browser::agent_browser_profile_details,
            agent_browser::agent_browser_refresh_profile,
            agent_browser::agent_browser_set_default_profile,
            agent_browser::agent_browser_remove_profile,
            agent_browser::browser_embed_status,
            agent_browser::browser_embed_ensure_bot_session,
            agent_browser::browser_embed_start,
            agent_browser::browser_embed_stop,
            agent_browser::browser_embed_tabs,
            agent_browser::browser_embed_new_tab,
            agent_browser::browser_embed_close_tab,
            agent_browser::browser_embed_activate_tab,
            agent_browser::browser_embed_navigate,
            agent_browser::browser_embed_history,
            agent_browser::browser_embed_frame,
            agent_browser::browser_embed_input,
            agent_browser::browser_embed_install_mcp,
            agent_browser::login::browser_login,
            agent_browser::login::browser_login_end,
            agent_browser::bring::browser_profiles,
            agent_browser::bring::browser_profile_use,
            agent_browser::bring::browser_sign_out,
            browser_extensions::browser_extensions,
            browser_extensions::browser_extension_add,
            browser_extensions::browser_extension_set,
            browser_extensions::browser_extension_remove,
            browser_extensions::browser_extension_retry,
            browser_extensions::browser_extension_folder,
            browser_extensions::browser_extension_popup,
            browser_extensions::browser_extension_answer,
            browser_extensions::browser_extension_open,
            native_browser::native_browser_state,
            native_browser::native_select_all,
            native_browser::native_browser_open_tab,
            native_browser::native_browser_activate_tab,
            native_browser::native_browser_follow_tab,
            native_browser::native_browser_close_tab,
            native_browser::native_browser_select_session,
            native_browser::native_browser_navigate,
            native_browser::native_browser_action,
            stage::native_place,
            chatgpt_dot::chatgpt_dot_status,
            chatgpt_dot::chatgpt_dot_history,
            chatgpt_dot::chatgpt_dot_send,
            update_check,
            update_install,
            after_update::update_resume_save,
            after_update::update_resume_checkpoint,
            after_update::update_resume_plan,
            after_update::update_resume_claim,
            after_update::update_resume_done,
            open_file,
            preview_file,
            run_targets,
            git_switch,
            list_projects,
            list_sessions,
            coffee_status,
            coffee_set,
            coffee_restore,
            coffee_uninstall,
            lock_desk,
            unlock_desk,
            is_locked,
            dropdown_apply,
            dropdown_leave,
            freefall::freefall_open,
            freefall::freefall_close,
            freefall::freefall_orders,
            freefall::freefall_show,
            freefall::freefall_order,
            freefall::freefall_view,
            freefall::freefall_fit,
            freefall::freefall_shortcut,
            freefall::freefall_draw,
            freefall::freefall_marks,
            freefall::show_desk,
            local_grounder::local_grounder_status,
            local_grounder::local_grounder_pull,
            local_grounder::local_grounder_refine,
            local_grounder::local_llm_chat,
            apns::apns_status,
            apns::apns_configure,
            apns::apns_remove,
            open_preview,
            preview_visible,
            preview_close,
            preview_nav,
            read_text,
            write_text,
            files_unsaved,
            open_external,
            chat_dir,
            prompt_ai::chat_rewrite,
            chat::catalog::chat_catalog,
            chat::control::chat_commands,
            chat::control::chat_context,
            chat::mcp_control::chat_mcp_live,
            chat::owner_shell::chat_shell_run,
            chat::owner_shell::chat_shell_stop,
            chat_history::chat_history_list,
            chat_history::chat_history_read,
            chat_history::chat_history_write,
            chat_history::chat_history_patch_meta,
            chat_history::chat_history_copy,
            chat_history::chat_history_delete,
            chat_history::chat_history_stats,
            chat_history::chat_history_recover,
            chat_history::chat_history_flushed,
            chat::connectors::chat_shared_mcp,
            agents::agent_cli_command,
            chat::chat_start,
            chat::chat_warm,
            chat::chat_send,
            chat::chat_pick_attachments,
            chat::chat_keep_image,
            chat::chat_card_image,
            chat::chat_interrupt,
            chat::chat_steer,
            chat::chat_unsteer,
            chat::chat_known_session,
            chat::control::chat_adjust,
            chat::title::chat_title,
            chat::chat_answer_permission,
            chat::chat_answer_question,
            chat::chat_hold_option,
            chat::chat_close,
            persistent_tools::persistent_get,
            persistent_tools::persistent_start,
            persistent_tools::persistent_resume,
            persistent_tools::persistent_pause,
            persistent_tools::persistent_confirm_finish,
            persistent_tools::persistent_reject_finish,
            persistent_tools::persistent_stop,
            persistent_tools::persistent_reset,
            persistent_tools::local_worker_get,
            persistent_tools::local_worker_set,
            persistent_tools::local_worker_test,
            mirror::mirror_open,
            mirror::mirror_close,
            mirror::mirror_send,
            mirror::mirror_set_mcp,
            mirror::mirror_interrupt,
            mirror::mirror_answer,
            orchestrator::workflow_list,
            orchestrator::workflow_save,
            orchestrator::workflow_delete,
            orchestrator::workflow_run,
            orchestrator::workflow_reassign,
            orchestrator::workflow_node_output,
            orchestrator::manager_gate_start,
            orchestrator::manager_gate_preview,
            orchestrator::manager_gate_status,
            orchestrator::manager_gate_reset,
            flow::host::flow_list,
            flow::host::flow_runs,
            flow::host::flow_run,
            flow::host::flow_plan,
            flow::host::flow_unplan,
            flow::host::flow_apply,
            flow::host::flow_pause,
            flow::host::flow_resume,
            flow::host::flow_stop,
            flow::host::flow_stop_session,
            flow::host::flow_resume_session,
            flow::host::flow_diff,
            flow::host::flow_fix,
            flow::host::flow_unmerge,
            flow::host::flow_merge,
            flow::host::flow_say,
            flow::host::flow_answer,
            flow::host::flow_peek,
            flow::host::flow_approvals,
            flow::host::flow_approve,
            flow::host::flow_edit,
            artifacts::host::artifact_list,
            pictures::host::picture_view,
            pictures::host::picture_save,
            artifacts::host::artifact_decide,
            artifacts::host::artifact_restore,
            orchestrator::workflow_pause,
            orchestrator::workflow_stop,
            orchestrator::workflow_approve,
            orchestrator::workflow_bus_messages,
            orchestrator::workflow_bus_send,
            orchestrator::create_session_worktree,
            worktree_disk::commands::worktree_disk_state,
            worktree_disk::commands::worktree_disk_volumes,
            worktree_disk::commands::worktree_disk_choose,
            worktree_disk::commands::worktree_disk_here,
            worktree_disk::commands::worktree_disk_drop,
            worktree_disk::commands::worktree_disk_users,
            worktree_disk::commands::worktree_disk_eject,
            worktree_disk::commands::worktree_disk_movable,
            worktree_disk::commands::worktree_disk_move,
            usage,
            model_benchmarks::model_benchmarks_get,
            list_agents,
            claude_discover_all,
            routing_get, routing_save, routing_resolve, routing_limited, routing_status,
            cpu_details, work_status, work_power, work_shared_clear, work_shared_usage, cloud_status, cloud_rules, cloud_consent, cloud_decide, cloud_runs, cloud_run_action, thermal_status, thermal_resume, fans_info, fans_install, fans_uninstall,
            accounts_list,
            prepare_account_switch,
            chat_carry_session,
            account_add,
            account_rename,
            account_remove,
            account_set_default,
            accounts_usage,
            skills_mcp_sync,
            skills_hub_load,
            skills_share_load,
            skills_share_give,
            skills_share_undo,
            skills_share_skill,
            skills_share_link,
            skills_share_only_claude,
            skills_share_keep,
            skills_share_news,
            skills_hub_toggle,
            skills_hub_add,
            skills_hub_test,
            design_skills,
            design_skills_set,
            account_api_add,
            account_usage_history,
            create_project,
            github_repos,
            clone_project,
            existing_project,
            dropped_paths,
            pasted_paths,
            recent_conversations,
            session_history, session_transcript, session_limit,
            quit_desk,
            cancel_system_quit,
            system_quit_dialog_shown,
            automations_list,
            automations_create,
            automations_update,
            automations_delete,
            automations_pause,
            automations_run_now,
            automations_wake,
            automations_look,
            automations_week,
            automations_runs,
            automations_templates,
            automations_channels,
            automations_channels_save,
            automations_test_email,
            automations_memory,
            automations_save_memory,
            automations_webhook,
            automations_workspace,
            docker_hosts_list,
            docker_host_save,
            docker_host_remove,
            docker_host_check,
            docker_snapshot,
            docker_start_container,
            docker_stop_container,
            docker_restart_container,
            docker_remove_container,
            docker_compose_dirs,
            docker_compose_up,
            docker_compose_down,
            docker_container_logs,
            docker_logs_follow,
            docker_logs_stop,
            docker_set_agent_access,
            servers_activity,
            servers_load,
            servers_scan_ssh,
            servers_save,
            servers_map_prompt,
            servers_map_result,
            review_status,
            review_diff,
            review_stage_path,
            review_unstage_path,
            review_stage_hunk,
            review_untracked_diff,
            review_graph,
            review_commit_diff,
            review_undo,
            review_discard_path,
            review_commit,
            review_list_commits,
            review_list_prs,
            review_create_pr,
            review_pr_checks,
            review_pr_diff,
            review_list_workflows,
            review_list_runs,
            review_dispatch_workflow,
            review_rerun_workflow,
            mcp_status,
            mcp_lazy_overview,
            mcp_lazy_set_enabled,
            mcp_lazy_set_eager,
            mcp_lazy_refresh,
            mcp_pending_approvals,
            mcp_answer_approval,
            mcp_action_log,
            mcp_plan,
            guardian::guardian_status,
            guardian::guardian_set_enabled,
            guardian::guardian_model_download,
            guardian::guardian_model_cancel,
            guardian::guardian_model_remove,
            guardian::guardian_events,
            guardian::guardian_classify_now,
            guardian::guardian_run_selftest,
            chat_mcp::temp_chat_create,
            chat_mcp::temp_chat_keep,
            chat_mcp::temp_chat_close,
            chat_mcp::temp_chat_list,
            chat_mcp::handoff_for_session_cmd,
        ]))
        .on_webview_event(|page, event| {
            if let ("main", tauri::WebviewEvent::DragDrop(event)) = (page.label(), event) {
                drag::note(&env::support_dir(), event);
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                file_panel_preview::forget(window);
            }
            if window.label() != "main" {
                return;
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                page_gone(window.app_handle());
                freefall::forget(window.app_handle());
            }
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                owner_events::looked(window.app_handle());
            }
            if matches!(event, tauri::WindowEvent::Focused(false)) {
                computer::clear_local_gesture(window.app_handle());
            }
            if matches!(event, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) {
                window_place::save_soon(window.app_handle(), window_place::file(&env::support_dir()));
            }
            #[cfg(windows)]
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                window_place::save_now(window, &window_place::file(&env::support_dir()));
            }
            let locked = window.state::<lock::Lock>().is_locked();
            if matches!(event, tauri::WindowEvent::Focused(false)) && !locked {
                dropdown::blurred(window.app_handle());
            }
            if matches!(event, tauri::WindowEvent::Resized(_)) {
                dropdown::resized(window.app_handle());
                stage::refresh(window.app_handle());
            }
            if matches!(event, tauri::WindowEvent::Moved(_)) {
                dropdown::moved(window.app_handle());
            }
            if !locked {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    let state = window.state::<App>();
                    let chats = window.state::<chat::Chats>();
                    if should_confirm_quit(state.sessions.persistent(), state.tiles(&chats).len(), unsaved_files()) {
                        api.prevent_close();
                        show_quit_dialog(window);
                    }
                }
                return;
            }
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => api.prevent_close(),
                // Locked: keep the window up front, whatever tried to move it away
                // (except the unlock dialog itself).
                tauri::WindowEvent::Focused(false) | tauri::WindowEvent::Resized(_)
                    if window.state::<lock::Lock>().holds_focus() =>
                {
                    if let Some(w) = crate::main_window(window.app_handle()) {
                        let _ = w.unminimize();
                        let _ = w.set_focus();
                    }
                }
                _ => {}
            }
        })
        .build(ctx)
        .expect("error while building desk")
        .run(|handle, event| {
            #[cfg(target_os = "macos")]
            if let RunEvent::Ready = event {
                mac_quit::install(handle);
            }
            if let RunEvent::ExitRequested { api, code, .. } = &event {
                static EXIT_FLUSHING: std::sync::atomic::AtomicBool =
                    std::sync::atomic::AtomicBool::new(false);
                if *code != Some(tauri::RESTART_EXIT_CODE)
                    && handle.state::<lock::Lock>().is_locked()
                {
                    api.prevent_exit();
                    one_copy::stays();
                } else if *code != Some(tauri::RESTART_EXIT_CODE)
                    && !chat_history::recently_flushed(handle)
                    && !EXIT_FLUSHING.swap(true, std::sync::atomic::Ordering::SeqCst)
                {
                    api.prevent_exit();
                    let app = handle.clone();
                    let exit_code = code.unwrap_or(0);
                    std::thread::spawn(move || {
                        chat_history::flush_on_exit(&app);
                        EXIT_FLUSHING.store(false, std::sync::atomic::Ordering::SeqCst);
                        app.exit(exit_code);
                    });
                }
            }
            if let RunEvent::Exit = event {
                end_work(handle);
            }
        });
}

#[cfg(test)]
mod remote_bridge_tests {
    use super::*;

    fn pending(dir: &Path, slug: &str, tool_use_id: &str, ts: u64) -> String {
        hooks::begin_request(
            dir,
            slug,
            &format!(r#"{{"tool_name":"Write","tool_input":{{"file_path":"{tool_use_id}.txt"}},"tool_use_id":"{tool_use_id}"}}"#),
            ts,
        )
        .unwrap()
    }

    #[test]
    fn review_stale_hook_cannot_approve_new_selection() {
        let dir = tempfile::tempdir().unwrap();
        let gate = PermissionGate::default();
        let now = remote::now();
        let first = pending(dir.path(), "unit", "request-1", now);
        // The first request ends (its hook timed out); a new one takes its place.
        hooks::finish_request(dir.path(), &first);
        let new_id = pending(dir.path(), "unit", "request-2", now + 1);
        assert_ne!(first, new_id);
        // The stale id can never approve the new request.
        assert!(gate.answer(dir.path(), &first, true).is_err());
        assert!(!dir.path().join("pending").join(format!("{new_id}.decision")).exists());
        let listed = gate.list(dir.path());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, new_id);
        assert!(gate.answer(dir.path(), &new_id, true).is_ok());
    }

    #[test]
    fn decision_is_bound_to_its_id_and_consumed_once() {
        let dir = tempfile::tempdir().unwrap();
        let gate = PermissionGate::default();
        let now = remote::now();
        let a = pending(dir.path(), "app-1", "t1", now);
        let b = pending(dir.path(), "app-2", "t2", now);
        let listed = gate.list(dir.path());
        assert_eq!(listed.len(), 2);
        let la = listed.iter().find(|p| p.id == a).unwrap();
        assert_eq!(la.tool.as_deref(), Some("Write"));
        assert_eq!(la.input.as_deref(), Some("file_path: t1.txt"));
        gate.answer(dir.path(), &a, false).unwrap();
        // Only a's decision exists, and it is deny.
        assert_eq!(hooks::take_decision(dir.path(), &b), None);
        let out = hooks::take_decision(dir.path(), &a).unwrap();
        assert!(out.contains(r#""behavior":"deny""#), "{out}");
        // Consumed: a second answer and a second take are refused.
        assert!(gate.answer(dir.path(), &a, true).is_err());
        assert_eq!(hooks::take_decision(dir.path(), &a), None);
        // b is untouched and still answerable once.
        gate.answer(dir.path(), &b, true).unwrap();
        assert!(gate.answer(dir.path(), &b, true).is_err(), "already answered");
    }

    #[test]
    fn unknown_malformed_and_notification_ids_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let gate = PermissionGate::default();
        let now = remote::now();
        // A Notification prompt (no waiting hook) is never listed or answerable.
        hooks::record(
            dir.path(),
            "app-3",
            "Notification",
            r#"{"notification_type":"permission_prompt","message":"Allow Bash?"}"#,
            now,
        )
        .unwrap();
        assert!(gate.list(dir.path()).is_empty());
        for id in ["app-3", "nope.1.2", "../state", "a/b", "", "x..y"] {
            for allow in [true, false] {
                assert!(gate.answer(dir.path(), id, allow).is_err(), "{id}");
            }
        }
        assert!(!dir.path().join("pending").exists() || std::fs::read_dir(dir.path().join("pending")).unwrap().next().is_none());
    }

    #[test]
    fn request_of_a_dead_hook_goes_stale() {
        let dir = tempfile::tempdir().unwrap();
        let old = pending(dir.path(), "app-4", "t", 1_000);
        assert!(hooks::read_pending_requests(dir.path(), 1_000).len() == 1);
        assert!(hooks::read_pending_requests(dir.path(), 1_000 + 3600).is_empty());
        assert!(hooks::answer_request(dir.path(), &old, true, 1_000 + 3600).is_err());
    }

    #[test]
    fn late_watchdog_does_not_interrupt_next_turn() {
        use chat::{Agent, ChatEvent, Chats, Config, Permission};
        use std::sync::mpsc;
        use std::time::Duration;

        let chats = Chats::default();
        let waiter = Arc::new(remote::TurnWaiter::default());
        let (tx, rx) = mpsc::channel();
        let sink = waiter.clone();
        chats
            .open(
                "call-1".into(),
                Config {
                    computer: None,
                    agent: Agent::Claude,
                    program: PathBuf::from("nonexistent-desk-watchdog-test"),
                    cwd: PathBuf::new(),
                    model: None,
                    effort: None,
                    permission: Permission::Read,
                    env: Vec::new(),
                disabled_mcp:vec![], mcp: Default::default(), acp: None,
                },
                move |event| {
                    if let ChatEvent::TurnEnd { interrupted, .. } = &event {
                        sink.finish(*interrupted);
                    }
                    let _ = tx.send(event);
                },
            )
            .unwrap();

        let t1 = waiter.begin().unwrap();
        chats.start_fake_turn("call-1", t1).unwrap();
        assert_eq!(rx.recv().unwrap(), ChatEvent::TurnStart);

        // Watchdog for turn 1 expires while turn 1 is still running.
        assert!(waiter.limit_reached(t1, Duration::from_millis(1)));

        // Before the watchdog acquires the chat lock, turn 1 finishes and turn 2 begins.
        chats.finish_fake_turn("call-1", false);
        assert!(matches!(
            rx.recv().unwrap(),
            ChatEvent::TurnEnd {
                interrupted: false,
                ..
            }
        ));
        let t2 = waiter.begin().unwrap();
        assert_ne!(t1, t2);
        chats.start_fake_turn("call-1", t2).unwrap();
        assert_eq!(rx.recv().unwrap(), ChatEvent::TurnStart);

        // The late watchdog for turn 1 must not interrupt turn 2.
        assert_eq!(chats.interrupt_turn("call-1", t1), Ok(false));
        assert!(chats.has_running_turn("call-1"));
        assert!(rx.try_recv().is_err());

        // The watchdog for turn 2 itself does interrupt turn 2.
        assert!(fire_call_watchdog(
            &waiter,
            &chats,
            "call-1",
            t2,
            Duration::from_millis(1),
        ));
        assert!(!chats.has_running_turn("call-1"));
        assert!(matches!(
            rx.recv().unwrap(),
            ChatEvent::TurnEnd {
                interrupted: true,
                ..
            }
        ));
        chats.close("call-1");
    }

    #[cfg(unix)]
    #[test]
    fn an_agent_hears_that_it_is_a_call_and_a_written_chat_does_not() {
        use chat::{Agent, Chats, Config, Permission};
        use std::os::unix::fs::PermissionsExt;

        let chats = Chats::default();
        let heard = |id: &str, send: &dyn Fn()| {
            let dir = tempfile::tempdir().unwrap();
            let program = dir.path().join("agent");
            std::fs::write(&program, "#!/bin/sh\nread -r line\nprintf '%s' \"$line\" > heard.tmp\nmv heard.tmp heard\nexec cat > /dev/null\n").unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
            let config = Config {
                computer: None, agent: Agent::Claude, program, cwd: dir.path().into(),
                model: None, effort: None, permission: Permission::Read, env: Vec::new(), disabled_mcp: vec![], mcp: Default::default(), acp: None,
            };
            chats.open(id.into(), config, |_| {}).unwrap();
            send();
            let file = dir.path().join("heard");
            let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
            while !file.exists() && std::time::Instant::now() < until {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let line: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
            chats.close(id);
            line["message"]["content"].as_str().unwrap().to_string()
        };
        let call = heard("call-hint", &|| say_in_call(&chats, "call-hint", 1, "Co z testami?").unwrap());
        assert!(call.contains(remote::CALL_HINT), "{call}");
        assert_eq!(conversations::without_note(&call), "Co z testami?", "the history shows only what was said");
        assert_eq!(heard("written", &|| chats.send_text("written", "Co z testami?".into()).unwrap()), "Co z testami?");
        for asked in ["rozpoznawania mowy", "po polsku", "zmień język tylko na wyraźną prośbę", "bez list, kodu i linków", "powtórzenie"] {
            assert!(remote::CALL_HINT.contains(asked), "{asked}");
        }
    }

    #[test]
    fn added_words_interrupt_an_agent_only_before_it_did_anything() {
        use chat::{Agent, ChatEvent, Chats, Config, Permission};
        use remote::Added;

        let chats = Chats::default();
        let waiter = Arc::new(remote::TurnWaiter::default());
        let sink = waiter.clone();
        let config = Config {
            computer: None, agent: Agent::Codex, program: PathBuf::from("nonexistent-desk-call-test"), cwd: std::env::temp_dir(),
            model: None, effort: None, permission: Permission::Ask, env: Vec::new(), disabled_mcp: vec![], mcp: Default::default(), acp: None,
        };
        chats.open("call-add".into(), config, move |event| collect_call_event(&sink, event)).unwrap();
        let add = || add_to_call_turn(&waiter, &chats, "call-add", "na niebiesko");
        assert_eq!(add(), Added::Later, "nothing runs");

        let turn = waiter.begin().unwrap();
        chats.start_fake_turn("call-add", turn).unwrap();
        collect_call_event(&waiter, ChatEvent::TextDelta { text: "Zmieniam".into() });
        assert_eq!(add(), Added::Restart);
        assert_eq!(waiter.wait(std::time::Duration::ZERO), Err("interrupted".into()));

        let turn = waiter.begin().unwrap();
        chats.start_fake_turn("call-add", turn).unwrap();
        let call = ChatEvent::ToolCall { id: "1".into(), name: "Edit".into(), input: "{}".into(), file_paths: vec![], recorded_at: None, parent: None, changes: vec![] };
        collect_call_event(&waiter, call);
        assert_eq!(add(), Added::Later);
        assert!(chats.has_running_turn("call-add"), "the edit is not left half done");
        collect_call_event(&waiter, ChatEvent::TextDelta { text: "Gotowe".into() });
        assert_eq!(waiter.progress().text.as_deref(), Some("Gotowe"), "refused words hide nothing");
        chats.close("call-add");
    }

    #[test]
    fn early_watchdog_prevents_stale_turn_from_starting() {
        use chat::{Agent, Chats, Config, Permission};
        use std::sync::mpsc;
        use std::time::Duration;

        let chats = Chats::default();
        let waiter = Arc::new(remote::TurnWaiter::default());
        let (tx, rx) = mpsc::channel();
        chats
            .open(
                "call-early".into(),
                Config {
                    computer: None,
                    agent: Agent::Claude,
                    program: PathBuf::from("nonexistent-desk-watchdog-test"),
                    cwd: PathBuf::new(),
                    model: None,
                    effort: None,
                    permission: Permission::Read,
                    env: Vec::new(),
                disabled_mcp:vec![], mcp: Default::default(), acp: None,
                },
                move |event| {
                    let _ = tx.send(event);
                },
            )
            .unwrap();

        let t1 = waiter.begin().unwrap();
        // Watchdog expires before send_text_for_turn acquires the chat lock.
        assert!(!fire_call_watchdog(
            &waiter,
            &chats,
            "call-early",
            t1,
            Duration::from_millis(1),
        ));
        assert!(
            chats
                .send_text_for_turn("call-early", t1, "stale".into())
                .is_err()
        );
        assert!(!chats.has_running_turn("call-early"));
        assert!(rx.try_recv().is_err());

        // Cancelling turn 1 allows turn 2 to proceed.
        waiter.cancel();
        let t2 = waiter.begin().unwrap();
        assert_ne!(t1, t2);
        chats.start_fake_turn("call-early", t2).unwrap();
        assert!(chats.has_running_turn("call-early"));
        chats.close("call-early");
    }
}

#[cfg(test)]
mod acl_tests {
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder};
    use tauri::webview::InvokeRequest;
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    #[test]
    fn native_file_drops_only_on_mac() {
        let ctx = super::context::<tauri::test::MockRuntime>();
        let main = ctx.config().app.windows.iter().find(|w| w.label == "main").unwrap();
        assert_eq!(main.drag_drop_enabled, cfg!(target_os = "macos"));
    }

    /// A command missing there is refused only when somebody clicks.
    #[test]
    fn every_command_is_granted_to_some_window() {
        let list = include_str!("../build.rs").split_once("const COMMANDS: &[&str] = &[").unwrap().1.split_once("];").unwrap().0;
        let granted = [include_str!("../capabilities/default.json"), include_str!("../capabilities/session.json")].concat();
        let missing: Vec<&str> = list
            .lines()
            .filter_map(|l| l.trim().strip_prefix('"')?.strip_suffix("\","))
            .filter(|cmd| !granted.contains(&format!("\"allow-{}\"", cmd.replace('_', "-"))))
            .collect();
        assert!(missing.is_empty(), "{missing:?}");
        assert!(list.contains("\"flow_run\""));
    }

    fn call(label: &str, url: &str, cmd: &str) -> Result<String, String> {
        let app = mock_builder()
            .manage(super::lock::Lock::default())
            .invoke_handler(tauri::generate_handler![super::is_locked])
            .build(super::context())
            .unwrap();
        let url: url::Url = url.parse().unwrap();
        let w = WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url.clone()))
            .build()
            .unwrap();
        invoke(&w, url, cmd)
    }

    /// The side panel: a second webview inside the main window.
    fn call_panel(url: &str, cmd: &str) -> Result<String, String> {
        let app = mock_builder()
            .manage(super::lock::Lock::default())
            .invoke_handler(tauri::generate_handler![super::is_locked])
            .build(super::context())
            .unwrap();
        let main: url::Url = "tauri://localhost".parse().unwrap();
        let w = WebviewWindowBuilder::new(&app, "main", WebviewUrl::External(main))
            .build()
            .unwrap();
        let url: url::Url = url.parse().unwrap();
        let panel = w
            .as_ref()
            .window()
            .add_child(
                tauri::webview::WebviewBuilder::new(
                    crate::preview::LABEL,
                    WebviewUrl::External(url.clone()),
                ),
                tauri::LogicalPosition::new(0.0, 0.0),
                tauri::LogicalSize::new(100.0, 100.0),
            )
            .unwrap();
        invoke(&Panel(panel), url, cmd)
    }

    struct Panel(tauri::Webview<tauri::test::MockRuntime>);
    impl AsRef<tauri::Webview<tauri::test::MockRuntime>> for Panel {
        fn as_ref(&self) -> &tauri::Webview<tauri::test::MockRuntime> {
            &self.0
        }
    }

    fn invoke<W: AsRef<tauri::Webview<tauri::test::MockRuntime>>>(
        w: &W,
        url: url::Url,
        cmd: &str,
    ) -> Result<String, String> {
        get_ipc_response(
            w,
            InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url,
                body: InvokeBody::default(),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        )
        .map(|b| format!("{:?}", b.deserialize::<serde_json::Value>().ok()))
        .map_err(|e| e.to_string())
    }

    /// The preview window loads untrusted pages: none of desk's commands
    /// (pty_write would type into a terminal) may be reachable from it.
    /// The app's own origin: tauri://localhost, http://tauri.localhost on Windows.
    const LOCAL: &str = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };

    /// Pages that are not desk's: a previewed file, a web page.
    const UNTRUSTED: [&str; 2] = ["deskpreview://localhost/t/mock.html", "https://example.com/"];

    #[test]
    fn only_the_main_window_can_call_desk_commands() {
        assert!(call("main", LOCAL, "is_locked").is_ok());
        // Allowed commands still fail here, because mock_builder registers only is_locked,
        // but never with "not allowed".
        let refused = |label, cmd| call(label, LOCAL, cmd).is_err_and(|e| e.contains("not allowed"));
        for cmd in ["browser_embed_status", "browser_embed_start", "freefall_open", "freefall_draw", "freefall_shortcut", "show_desk"] {
            assert!(!refused("main", cmd), "main must be allowed to call {cmd}");
        }
        // The bar over the system only shows things and passes on what the person did in it.
        for cmd in ["freefall_order", "freefall_view", "freefall_fit"] {
            assert!(!refused("freefall", cmd), "the bar must be allowed to call {cmd}");
            assert!(refused("freefall-marks", cmd), "a drawing must not be allowed to call {cmd}");
        }
        // What Desk draws there only shows things.
        assert!(!refused("freefall-marks", "freefall_marks"));
        assert!(refused("freefall", "freefall_marks"));
        for cmd in [
            "chat_send",
            "chat_start",
            "chat_warm",
            "chat_shell_run",
            "chat_shell_stop",
            "chat_history_list",
            "chat_history_read",
            "chat_history_write",
            "chat_history_patch_meta",
            "chat_history_copy",
            "chat_history_delete",
            "chat_history_stats",
            "chat_history_recover",
            "chat_history_flushed",
            "screen_capture",
            "screen_click",
            "screen_open_app",
            "screen_ground_target",
            "screen_quick_plan",
            "screen_quick_run",
            "screen_quick_numbers",
            "screen_quick_pick",
            "screen_quick_look",
            "screen_risk",
            "replay_list",
            "replay_get",
            "replay_save",
            "replay_delete",
            "replay_record_start",
            "replay_record_stop",
            "replay_record_state",
            "replay_play_start",
            "replay_play_continue",
            "replay_play_stop",
            "replay_agent_draft",
            "replay_browser_controls",
            "replay_open_browser_tab",
            "narration_sources",
            "narration_start",
            "narration_stop",
            "narration_drop_frame",
            "narration_discard",
            "narration_open_screen_settings",
            "screen_dictate_insert",
            "voice_start",
            "freefall_orders",
            "freefall_show",
            "freefall_draw",
            "freefall_open",
            "freefall_shortcut",
            "show_desk",
            "computer_answer",
            "mcp_answer_approval",
            "chat_answer_permission",
            "pty_write",
            "write_text",
            "browser_embed_start",
        ] {
            assert!(refused("freefall", cmd), "the bar must not be allowed to call {cmd}");
            assert!(refused("freefall-marks", cmd), "a drawing must not be allowed to call {cmd}");
        }
        // An order from the bar can mean "yes, click": the window of a single session
        // may neither take nor give one.
        assert!(!refused("main", "freefall_orders"));
        for cmd in ["freefall_orders", "freefall_show", "freefall_order"] {
            assert!(refused("session-chat-1", cmd), "a session window must not be allowed to call {cmd}");
        }
        // Only the main window says yes to an agent that wants the computer.
        assert!(!refused("main", "computer_answer"));
        // Granted by webview, not window: the panel shares the main window.
        assert!(call_panel(LOCAL, "is_locked").is_err());
        for url in UNTRUSTED {
            let denied = call("preview", url, "is_locked");
            assert!(denied.is_err(), "{url}: {denied:?}");
            let denied = call_panel(url, "is_locked");
            assert!(denied.is_err(), "panel {url}: {denied:?}");
        }
    }

    /// Global shortcuts, voice, screen access and chat belong to Desk's own page.
    #[test]
    fn only_the_main_window_can_control_shortcuts_voice_screen_and_chat() {
        let denied = |r: Result<String, String>| r.is_err_and(|e| e.contains("not allowed"));
        for cmd in [
            "voice_model_status",
            "voice_model_download",
            "voice_model_cancel",
            "voice_remove_legacy_models",
            "voice_retry_last",
            "dictation_words_get",
            "dictation_words_add",
            "dictation_words_update",
            "dictation_words_delete",
            "dictation_words_set_learning",
            "dictation_words_promote_candidate",
            "dictation_words_reject_candidate",
            "dictation_words_clear_blacklist",
            "dictation_words_observe_edit",
            "voice_open_mic_settings",
            "voice_start",
            "voice_stop",
            "voice_speak",
            "voice_speak_stop",
            "voice_tts_retry",
            "voice_call_start",
            "voice_shortcut",
            "voice_set_shortcut",
            "voice_engine_status",
            "voice_engine_set",
            "voice_engine_set_key",
            "voice_engine_clear_key",
            "voice_live_start",
            "voice_live_stop",
            "voice_live_text",
            "transcription_status",
            "transcription_settings",
            "transcription_set_settings",
            "transcription_accept_privacy",
            "transcription_start",
            "transcription_pause",
            "transcription_resume",
            "transcription_stop",
            "transcription_list",
            "transcription_get",
            "transcription_rename_speaker",
            "transcription_update_title",
            "transcription_set_task_status",
            "transcription_summarize",
            "transcription_ask",
            "transcription_save_to_project",
            "transcription_append_note",
            "transcription_create_plan_task",
            "transcription_send_phone",
            "transcription_delete",
            "screen_ax",
            "screen_front",
            "screen_window_at",
            "gesture_environment",
            "open_camera_settings",
            "screen_ocr",
            "screen_permissions",
            "screen_move",
            "screen_click",
            "screen_window_box",
            "screen_under",
            "screen_draw",
            "screen_scroll",
            "screen_capture",
            "remarks_list",
            "remarks_remove",
            "remarks_take",
            "remarks_settle",
            "remarks_detach",
            "remarks_live",
            "remarks_heard",
            "screen_type",
            "screen_dictate_insert",
            "screen_key",
            "screen_activity",
            "screen_open_app",
            "screen_ground_target",
            "screen_quick_plan",
            "screen_quick_run",
            "screen_quick_numbers",
            "screen_quick_pick",
            "screen_quick_look",
            "screen_risk",
            "replay_list",
            "replay_get",
            "replay_save",
            "replay_delete",
            "replay_record_start",
            "replay_record_stop",
            "replay_record_state",
            "replay_play_start",
            "replay_play_continue",
            "replay_play_stop",
            "replay_agent_draft",
            "replay_browser_controls",
            "replay_open_browser_tab",
            "narration_sources",
            "narration_start",
            "narration_stop",
            "narration_drop_frame",
            "narration_discard",
            "narration_open_screen_settings",
            "live_guard",
            "dropdown_apply",
            "dropdown_leave",
            "freefall_open",
            "freefall_close",
            "freefall_orders",
            "freefall_show",
            "freefall_draw",
            "local_grounder_status",
            "local_grounder_pull",
            "local_grounder_refine",
            "local_llm_chat",
            "apns_status",
            "apns_configure",
            "apns_remove",
            "agent_browser_status",
            "agent_browser_apply",
            "agent_browser_import_cookies",
            "agent_browser_import_profiles",
            "agent_browser_import_folder",
            "agent_browser_open_fda",
            "agent_browser_profile_details",
            "agent_browser_refresh_profile",
            "agent_browser_set_default_profile",
            "agent_browser_remove_profile",
            "browser_embed_status",
            "browser_embed_ensure_bot_session",
            "browser_embed_start",
            "browser_embed_stop",
            "browser_embed_tabs",
            "browser_embed_new_tab",
            "browser_embed_close_tab",
            "browser_embed_activate_tab",
            "browser_embed_navigate",
            "browser_embed_history",
            "browser_embed_frame",
            "browser_embed_input",
            "browser_embed_install_mcp",
            "browser_login",
            "browser_login_end",
            "browser_profiles",
            "browser_profile_use",
            "browser_sign_out",
            "browser_extensions",
            "browser_extension_add",
            "browser_extension_set",
            "browser_extension_remove",
            "browser_extension_retry",
            "browser_extension_folder",
            "browser_extension_popup",
            "browser_extension_answer",
            "browser_extension_open",
            "native_browser_state",
            "native_browser_open_tab",
            "native_browser_activate_tab",
            "native_browser_follow_tab",
            "native_browser_close_tab",
            "native_browser_select_session",
            "native_browser_navigate",
            "native_browser_action",
            "native_place",
            "chatgpt_dot_status",
            "chatgpt_dot_history",
            "chatgpt_dot_send",
            "chat_start",
            "chat_warm",
            "chat_send",
            "chat_pick_attachments",
            "chat_keep_image",
            "chat_card_image",
            "pasted_paths",
            "chat_interrupt",
            "chat_adjust",
            "chat_title",
            "chat_answer_permission",
            "chat_answer_question",
            "chat_hold_option",
            "chat_close",
            "chat_commands",
            "chat_context",
            "chat_mcp_live",
            "chat_shell_run",
            "chat_shell_stop",
            "chat_history_list",
            "chat_history_read",
            "chat_history_write",
            "chat_history_patch_meta",
            "chat_history_copy",
            "chat_history_delete",
            "chat_history_stats",
            "chat_history_recover",
            "chat_history_flushed",
            "chat_shared_mcp",
            "routing_resolve",
            "routing_limited",
            "mirror_open",
            "mirror_close",
            "mirror_send",
            "mirror_set_mcp",
            "mirror_interrupt",
            "mirror_answer",
            "mcp_status",
            "mcp_lazy_overview",
            "mcp_lazy_set_enabled",
            "mcp_lazy_set_eager",
            "mcp_lazy_refresh",
            "mcp_pending_approvals",
            "mcp_answer_approval",
            "mcp_action_log",
            "mcp_plan",
            "guardian_status",
            "guardian_set_enabled",
            "guardian_model_download",
            "guardian_model_cancel",
            "guardian_model_remove",
            "guardian_events",
            "guardian_classify_now",
            "guardian_run_selftest",
            "temp_chat_create",
            "temp_chat_keep",
            "temp_chat_close",
            "temp_chat_list",
            "handoff_for_session_cmd",
            "review_graph",
            "review_commit_diff",
            "review_undo",
            "review_untracked_diff",
            "automations_workspace",
            "automations_wake",
            "automations_look",
            "automations_week",
        ] {
            // Past the ACL (this mock app has no handler for it, so "not found").
            let main = call("main", LOCAL, cmd);
            assert!(main.as_ref().is_err_and(|e| e.contains("not found")), "{cmd}: {main:?}");
            assert!(denied(call_panel(LOCAL, cmd)), "{cmd}");
            for url in UNTRUSTED {
                assert!(denied(call("preview", url, cmd)), "{cmd} {url}");
                assert!(denied(call_panel(url, cmd)), "{cmd} panel {url}");
            }
        }
    }

    #[test]
    fn owner_shell_commands_are_not_reachable_from_mcp_or_phone() {
        let forbidden = ["chat_shell_run", "chat_shell_stop"];
        let defs = crate::mcp::tool_definitions(true);
        let names: Vec<&str> = defs
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        for cmd in forbidden {
            assert!(!names.contains(&cmd), "MCP tool_definitions must not expose {cmd}");
            assert!(!crate::mcp::READ_TOOLS.contains(&cmd), "READ_TOOLS must not expose {cmd}");
            assert!(!crate::mcp::WRITE_TOOLS.contains(&cmd), "WRITE_TOOLS must not expose {cmd}");
            assert!(!crate::mcp::CHAT_TOOLS.contains(&cmd), "CHAT_TOOLS must not expose {cmd}");
            assert!(!crate::mcp::FLOW_TOOLS.contains(&cmd), "FLOW_TOOLS must not expose {cmd}");
            assert!(!crate::artifacts::tools::ALL.contains(&cmd), "artifacts tools must not expose {cmd}");
        }
        for payload in [
            r#"{"type":"chat_shell_run","chatId":"c1","cwd":"/tmp","command":"id"}"#,
            r#"{"type":"chatShellRun","chatId":"c1","cwd":"/tmp","command":"id"}"#,
            r#"{"type":"chat_shell_stop","runId":"sh-1"}"#,
            r#"{"type":"chatShellStop","runId":"sh-1"}"#,
        ] {
            assert!(
                serde_json::from_str::<crate::remote::Request>(payload).is_err(),
                "phone server Request must reject {payload}"
            );
        }
        for payload in [
            r#"{"kind":"chat_shell_run","chatId":"c1","cwd":"/tmp","command":"id"}"#,
            r#"{"kind":"chatShellRun","chatId":"c1","cwd":"/tmp","command":"id"}"#,
            r#"{"kind":"chat_shell_stop","runId":"sh-1"}"#,
            r#"{"kind":"chatShellStop","runId":"sh-1"}"#,
        ] {
            assert!(
                serde_json::from_str::<crate::phone::Action>(payload).is_err(),
                "phone Action must reject {payload}"
            );
        }
    }

    #[test]
    fn chat_history_commands_are_not_reachable_from_mcp_or_phone() {
        let forbidden = [
            "chat_history_list",
            "chat_history_read",
            "chat_history_write",
            "chat_history_patch_meta",
            "chat_history_copy",
            "chat_history_delete",
            "chat_history_stats",
            "chat_history_recover",
            "chat_history_flushed",
        ];
        let defs = crate::mcp::tool_definitions(true);
        let names: Vec<&str> = defs
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        for cmd in forbidden {
            assert!(!names.contains(&cmd), "MCP tool_definitions must not expose {cmd}");
            assert!(!crate::mcp::READ_TOOLS.contains(&cmd), "READ_TOOLS must not expose {cmd}");
            assert!(!crate::mcp::WRITE_TOOLS.contains(&cmd), "WRITE_TOOLS must not expose {cmd}");
            assert!(!crate::mcp::CHAT_TOOLS.contains(&cmd), "CHAT_TOOLS must not expose {cmd}");
            assert!(!crate::mcp::FLOW_TOOLS.contains(&cmd), "FLOW_TOOLS must not expose {cmd}");
            assert!(!crate::artifacts::tools::ALL.contains(&cmd), "artifacts tools must not expose {cmd}");
            assert!(
                !call("session-chat-1", LOCAL, cmd).is_err_and(|e| e.contains("not allowed")),
                "session-* window must be allowed to call {cmd}"
            );
        }
        for payload in [
            r#"{"type":"chat_history_read","id":"c1"}"#,
            r#"{"type":"chatHistoryRead","id":"c1"}"#,
            r#"{"type":"chat_history_list"}"#,
        ] {
            assert!(
                serde_json::from_str::<crate::remote::Request>(payload).is_err(),
                "phone server Request must reject {payload}"
            );
        }
        for payload in [
            r#"{"kind":"chat_history_read","id":"c1"}"#,
            r#"{"kind":"chatHistoryRead","id":"c1"}"#,
            r#"{"kind":"chat_history_list"}"#,
        ] {
            assert!(
                serde_json::from_str::<crate::phone::Action>(payload).is_err(),
                "phone Action must reject {payload}"
            );
        }
    }
}

#[cfg(test)]
mod run_instance_tests {
    use super::*;

    fn sess(path: &str, agent: &str, instance: u32) -> tmux::SessionInfo {
        tmux::SessionInfo {
            slug: format!("{agent}-{instance}"),
            path: path.into(),
            agent: agent.into(),
            instance,
            account: String::new(),
        }
    }

    #[test]
    fn concurrent_run_launches_get_distinct_instances() {
        let existing = vec![
            sess("/p/app", "run", 1),
            sess("/p/app", "claude", 2),
            sess("/p/other", "run", 2),
        ];
        let none = layout::Layout::default();
        assert_eq!(next_free_run_instance(&existing, &none, "/p/app", 1, |_| false), Ok(2));
        assert_eq!(
            next_free_run_instance(&existing, &none, "/p/app", 1, |n| n == 2),
            Ok(3)
        );
        assert_eq!(next_free_run_instance(&existing, &none, "/p/app", 5, |_| false), Ok(5));
        assert_eq!(next_free_run_instance(&existing, &none, "/p/other", 1, |_| false), Ok(1));
    }

    #[test]
    fn sessions_that_sleep_keep_their_numbers() {
        let slept = |agent: &str, instance| layout::SleptSession { slug: format!("{agent}-{instance}"), path: "/p/app".into(), agent: agent.into(), instance, ..Default::default() };
        let layout = layout::Layout { slept: vec![slept("claude", 0), slept("claude", 2), slept("run", 2)], ..Default::default() };
        let live = vec![sess("/p/app", "claude", 1), sess("/p/app", "run", 1)];
        // What a Manager, the phone, a workflow and a handoff get.
        assert_eq!(chat_mcp::free_instance(&live, &layout, "/p/app", "claude", 0, 65), 3);
        assert_eq!(chat_mcp::free_instance(&live, &layout, "/p/app", "codex", 0, 65), 0);
        assert_eq!(chat_mcp::free_instance(&live, &layout, "/p/other", "claude", 0, 65), 0);
        // Going on with a conversation in the session asked for, unless that one sleeps.
        assert_eq!(chat_mcp::free_instance(&[], &layout, "/p/app", "claude", 1, 64), 1);
        assert_eq!(chat_mcp::free_instance(&[], &layout, "/p/app", "claude", 2, 64), 3);
        assert!(chat_mcp::instance_taken(&[], &layout, "/p/app", "claude", 2));
        // A run asked for by its number wakes up; a new one passes over it.
        assert_eq!(next_free_run_instance(&live, &layout, "/p/app", 2, |_| false), Ok(2));
        assert_eq!(next_free_run_instance(&live, &layout, "/p/app", 1, |_| false), Ok(3));
    }
}

#[cfg(test)]
mod main_window_tests {
    use tauri::test::mock_builder;
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

    /// A link opened in the side panel puts a second webview in the window;
    /// ⌘` then did nothing until desk restarted.
    #[test]
    fn the_window_is_found_with_a_preview_open() {
        let app = mock_builder().build(super::context()).unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
            .build()
            .unwrap();
        main.as_ref()
            .window()
            .add_child(
                tauri::webview::WebviewBuilder::new(crate::preview::LABEL, WebviewUrl::default()),
                tauri::LogicalPosition::new(0.0, 0.0),
                tauri::LogicalSize::new(100.0, 100.0),
            )
            .unwrap();
        assert!(app.get_webview_window("main").is_none(), "the trap main_window avoids");
        assert_eq!(super::main_window(&app).map(|w| w.label().to_string()), Some("main".into()));
    }
}

#[cfg(test)]
mod session_lock_tests {
    use super::*;
    use tauri::test::mock_builder;

    struct NoopRunner;
    impl automations::BotRunner for NoopRunner {
        fn run(&self, _req: &automations::RunRequest) -> Result<String, String> {
            Ok(String::new())
        }
    }

    #[test]
    fn session_commands_refuse_while_locked() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("proj");
        std::fs::create_dir_all(&project).unwrap();
        let app_state = App {
            sessions: backend::Backend::native_for_test(native::Native::new(Arc::new(|_, _| {}))),
            hooks: hooks::HookFiles {
                settings: dir.path().join("hooks.json"),
                state_dir: dir.path().join("state"),
            },
            layout_path: dir.path().join("layout.json"),
            prompt_editor: None,
            tmux_menu: AtomicBool::new(false),
            win_place: AtomicBool::new(true),
            open_lock: Mutex::default(),
            said: Default::default(),
            #[cfg(target_os = "macos")]
            mac_keys_map: Arc::new(Mutex::new(std::collections::BTreeMap::new())),
            _watcher: Mutex::new(None),
        };
        let auto = automations::AppAutomations(Arc::new(automations::Automations::new(
            dir.path(),
            Arc::new(NoopRunner),
            Arc::new(|_, _| {}),
        )));
        let app = mock_builder()
            .manage(app_state)
            .manage(lock::Lock::default())
            .manage(auto)
            .build(context())
            .unwrap();

        app.state::<lock::Lock>().set_locked_for_test(true);

        // open_session and kill_session take a real AppHandle<Wry> (the MCP registry needs
        // it), so the mock runtime cannot call them. Both start with unlocked(&lock); check
        // that guard on the same managed Lock.
        let lock_err = unlocked(&app.state::<lock::Lock>()).unwrap_err().to_lowercase();
        assert!(lock_err.contains("zablokowany") || lock_err.contains("locked"), "{lock_err}");

        // automations_run_now takes a real AppHandle<Wry>, so the mock runtime cannot call it;
        // its first line is the same unlocked(&lock) check.
    }

    #[cfg(unix)]
    #[test]
    fn native_sessions_save_restore_snapshots_without_tmux() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("sklep");
        let state_dir = dir.path().join("state");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&state_dir).unwrap();

        let native = native::Native::new(Arc::new(|_, _| {}));
        let slug = "sklep-claude-0";
        native
            .start(
                slug,
                &project,
                &["/bin/sh".into(), "-c".into(), "sleep 30".into()],
                &[],
                "claude",
                0,
                "claude-default",
            )
            .unwrap();
        let conv = "11111111-2222-4333-8444-555555555555";
        let transcript = dir.path().join(format!("{conv}.jsonl"));
        std::fs::write(&transcript, "{}\n").unwrap();
        let payload = serde_json::json!({ "session_id": conv, "transcript_path": transcript }).to_string();
        hooks::record(&state_dir, slug, "Stop", &payload, 1).unwrap();

        let app_state = App {
            sessions: backend::Backend::native_for_test(native),
            hooks: hooks::HookFiles {
                settings: dir.path().join("hooks.json"),
                state_dir,
            },
            layout_path: dir.path().join("layout.json"),
            prompt_editor: None,
            tmux_menu: AtomicBool::new(false),
            win_place: AtomicBool::new(true),
            open_lock: Mutex::default(),
            said: Default::default(),
            #[cfg(target_os = "macos")]
            mac_keys_map: Arc::new(Mutex::new(std::collections::BTreeMap::new())),
            _watcher: Mutex::new(None),
        };
        let saver = restore::Saver::new(dir.path());
        save_restore_snapshots_for(&app_state, &saver, false);
        app_state.sessions.shutdown();

        // After Desk closes or crashes without tmux, the chat session returns in restore::pending.
        let pending = restore::pending(&saver.store().load_all(), &[]);
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].slug, slug);
        assert_eq!(pending[0].agent, "claude");
        assert_eq!(pending[0].resume.as_deref(), Some(conv));
    }

    #[cfg(unix)]
    #[test]
    fn native_cli_chat_preserves_conversation_model_and_effort_without_tmux() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("sklep");
        let state_dir = dir.path().join("state");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&state_dir).unwrap();

        let native = native::Native::new(Arc::new(|_, _| {}));
        let slug = "sklep-claude-cli";
        native
            .start(
                slug,
                &project,
                &["/bin/sh".into(), "-c".into(), "sleep 30".into()],
                &[],
                "claude",
                0,
                "claude-default",
            )
            .unwrap();
        let conv = "22222222-3333-4444-8555-666666666666";
        let transcript = dir.path().join(format!("{conv}.jsonl"));
        std::fs::write(
            &transcript,
            "{\"type\":\"assistant\",\"message\":{\"model\":\"claude-haiku-4-5-20251001\",\"content\":[]}}\n",
        )
        .unwrap();
        let payload = serde_json::json!({ "session_id": conv, "transcript_path": transcript }).to_string();
        hooks::record(&state_dir, slug, "Stop", &payload, 1).unwrap();

        let app_state = App {
            sessions: backend::Backend::native_for_test(native),
            hooks: hooks::HookFiles {
                settings: dir.path().join("hooks.json"),
                state_dir,
            },
            layout_path: dir.path().join("layout.json"),
            prompt_editor: None,
            tmux_menu: AtomicBool::new(false),
            win_place: AtomicBool::new(true),
            open_lock: Mutex::default(),
            said: Default::default(),
            #[cfg(target_os = "macos")]
            mac_keys_map: Arc::new(Mutex::new(std::collections::BTreeMap::new())),
            _watcher: Mutex::new(None),
        };
        let saver = restore::Saver::new(dir.path());
        saver.remember_selection(slug, Some("claude-sonnet-4-6".into()), Some("low".into()));
        save_restore_snapshots_for(&app_state, &saver, false);
        app_state.sessions.shutdown();

        let snap = saver.store().load(slug).unwrap();
        assert_eq!(snap.resume.as_deref(), Some(conv));
        // Transcript recorded a /model switch to Haiku, while effort stays "low".
        assert_eq!(snap.model.as_deref(), Some("claude-haiku-4-5-20251001"));
        assert_eq!(snap.effort.as_deref(), Some("low"));
        let base = agents::restore_command("claude", snap.resume.as_deref()).unwrap().unwrap();
        let cmd = agents::selected_command("claude", &base, snap.model.as_deref(), snap.effort.as_deref()).unwrap();
        assert!(cmd.contains(&format!("--resume {conv}")), "{cmd}");
        assert!(cmd.contains("--model=claude-haiku-4-5-20251001"), "{cmd}");
        assert!(cmd.contains("--effort=low"), "{cmd}");
    }
}

#[cfg(test)]
mod automations_lock_tests {
    use std::sync::Arc;
    use tauri::Manager;
    use tauri::test::mock_builder;

    struct NoopRunner;
    impl super::automations::BotRunner for NoopRunner {
        fn run(&self, _req: &super::automations::RunRequest) -> Result<String, String> {
            Ok("ok".into())
        }
    }

    fn locked_err(err: String) -> bool {
        err.contains("locked") || err.contains("zablokowany")
    }

    #[test]
    fn bot_commands_persist_a_manual_bot_and_reload_its_memory_and_runs() {
        let tmp = tempfile::tempdir().unwrap();
        let engine = Arc::new(super::automations::Automations::new(
            tmp.path(), Arc::new(NoopRunner), Arc::new(|_, _| {}),
        ));
        let app = mock_builder()
            .manage(super::lock::Lock::default())
            .manage(super::automations::AppAutomations(engine.clone()))
            .build(super::context()).unwrap();
        // Same camelCase payload as the native form. No runner or real account is used.
        let spec = serde_json::from_value(serde_json::json!({
            "name": "Notes", "avatar": "bot-fix", "prompt": "Read local notes",
            "host": "local", "agent": "claude", "projectPath": tmp.path(),
            "triggers": [{ "kind": "manual" }],
            "permissions": { "mode": "ask", "allowedTools": [] },
            "replies": ["inApp"], "dailyLimit": null, "paused": false
        })).unwrap();
        let bot = super::automations_create(app.state(), app.state(), spec).unwrap();
        super::automations_save_memory(app.state(), app.state(), bot.id.clone(), "Remember this".into()).unwrap();
        assert_eq!(super::automations_list(app.state()).unwrap()[0].bot.id, bot.id);
        let run = engine.run_blocking(&bot.id, "manual", false).unwrap();
        assert_eq!(run.summary, "ok");
        let reloaded = super::automations::Automations::new(tmp.path(), Arc::new(NoopRunner), Arc::new(|_, _| {}));
        assert_eq!(reloaded.list()[0], bot);
        assert_eq!(reloaded.memory(&bot.id).unwrap(), "Remember this");
        assert_eq!(reloaded.runs(&bot.id), vec![run]);
        super::automations_pause(app.state(), app.state(), bot.id.clone(), true).unwrap();
        assert!(super::automations_list(app.state()).unwrap()[0].bot.spec.paused);
        let mut edited = bot.spec;
        edited.name = "Updated notes".into();
        super::automations_update(app.state(), app.state(), bot.id.clone(), edited).unwrap();
        assert_eq!(super::automations_list(app.state()).unwrap()[0].bot.spec.name, "Updated notes");
        super::delete_bot(app.handle(), app.state(), app.state(), &bot.id).unwrap();
        assert!(super::automations_list(app.state()).unwrap().is_empty());
        let reloaded = super::automations::Automations::new(tmp.path(), Arc::new(NoopRunner), Arc::new(|_, _| {}));
        assert!(reloaded.list().is_empty());
    }

    /// M-23, W-08: the failure of a deleted automation stayed on Start and under the bell, also after a restart.
    #[test]
    fn what_a_deleted_bot_has_said_goes_with_it_and_old_leftovers_go_at_the_start() {
        use super::{evening, inbox, owner_events::What};
        let tmp = tempfile::tempdir().unwrap();
        let engine = Arc::new(super::automations::Automations::new(tmp.path(), Arc::new(NoopRunner), Arc::new(|_, _| {})));
        let app = mock_builder()
            .manage(super::lock::Lock::default())
            .manage(super::automations::AppAutomations(engine.clone()))
            .manage(inbox::Inbox::new(tmp.path().join("inbox.json")))
            .build(super::context()).unwrap();
        let new = |name: &str| {
            let spec = super::automations::BotSpec { name: name.into(), ..super::automations::BotSpec::default() };
            super::automations_create(app.state(), app.state(), serde_json::to_value(&spec).unwrap()).unwrap().id
        };
        let (gone, stays) = (new("Audit"), new("Notes"));
        let entry = |id: &str, chat: &str| inbox::Entry::new(id.into(), chat.into(), What::Failed, 1);
        let say = |id: &str, chat: &str| inbox::add(app.handle(), entry(id, chat), false);
        let chats = || {
            let list = inbox::for_phone(app.handle());
            let mut chats: Vec<String> = list["rows"].as_array().unwrap().iter().map(|r| r["chat"].as_str().unwrap().to_string()).collect();
            chats.sort();
            (chats, list["dots"].as_array().unwrap().len())
        };
        let (kept, session) = (format!("bot:{stays}"), "claude-shop".to_string());
        say("bot:run-1", &format!("bot:{gone}"));
        say("bot:run-2", &kept);
        say("3", &session);
        super::delete_bot(app.handle(), app.state(), app.state(), &gone).unwrap();
        assert_eq!(chats(), (vec![kept.clone(), session.clone()], 2), "neither its row nor its dot is left");

        // From before: a bot that is not there any more, in the list and on the page of the morning.
        std::fs::write(tmp.path().join("morning.json"), serde_json::json!({ "results": [entry("bot:run-0", "bot:bot-old"), entry("4", &kept)] }).to_string()).unwrap();
        app.manage(evening::Evening::new(tmp.path()));
        say("bot:run-0", "bot:bot-old");
        super::forget_deleted_bots(app.handle(), &engine);
        assert_eq!(chats(), (vec![kept.clone(), session], 2));
        let morning = std::fs::read_to_string(tmp.path().join("morning.json")).unwrap();
        assert!(morning.contains(&kept) && !morning.contains("bot-old"), "{morning}");

        // A store that cannot be read is no proof that its bots are gone.
        let broken = tempfile::tempdir().unwrap();
        std::fs::write(broken.path().join("automations.json"), "not-json").unwrap();
        super::forget_deleted_bots(app.handle(), &super::automations::Automations::new(broken.path(), Arc::new(NoopRunner), Arc::new(|_, _| {})));
        assert_eq!(chats().0.len(), 2);
    }

    #[test]
    fn corrupt_bot_store_is_an_error_not_an_empty_list() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("automations.json"), "not-json").unwrap();
        let engine = Arc::new(super::automations::Automations::new(tmp.path(), Arc::new(NoopRunner), Arc::new(|_, _| {})));
        let app = mock_builder().manage(super::automations::AppAutomations(engine)).build(super::context()).unwrap();
        assert!(super::automations_list(app.state()).is_err());
        assert_eq!(std::fs::read_to_string(tmp.path().join("automations.json")).unwrap(), "not-json");
    }

    #[test]
    fn automations_commands_require_unlocked_state() {
        let tmp = tempfile::tempdir().unwrap();
        let engine = Arc::new(super::automations::Automations::new(
            tmp.path(),
            Arc::new(NoopRunner),
            Arc::new(|_, _| {}),
        ));
        let lock = super::lock::Lock::default();
        let app = mock_builder()
            .manage(lock)
            .manage(super::automations::AppAutomations(engine.clone()))
            .build(super::context())
            .unwrap();

        let spec = super::automations::BotSpec {
            name: "Guarded".into(),
            triggers: vec![super::automations::Trigger::Webhook {
                path: "guard".into(),
            }],
            ..super::automations::BotSpec::default()
        };
        let bot = super::automations_create(app.state(), app.state(), serde_json::to_value(&spec).unwrap()).unwrap();
        super::automations_save_memory(app.state(), app.state(), bot.id.clone(), "orig".into())
            .unwrap();

        app.state::<super::lock::Lock>().set_locked_for_test(true);

        assert!(locked_err(
            super::automations_create(app.state(), app.state(), serde_json::to_value(&spec).unwrap()).unwrap_err()
        ));
        assert!(locked_err(
            super::automations_update(app.state(), app.state(), bot.id.clone(), spec).unwrap_err()
        ));
        assert!(locked_err(
            super::automations_pause(app.state(), app.state(), bot.id.clone(), true).unwrap_err()
        ));
        assert!(locked_err(
            super::automations_memory(app.state(), app.state(), bot.id.clone()).unwrap_err()
        ));
        assert!(locked_err(
            super::automations_save_memory(app.state(), app.state(), bot.id.clone(), "new".into())
                .unwrap_err()
        ));
        assert!(locked_err(
            super::automations_webhook(app.state(), app.state(), bot.id.clone())
                .err()
                .expect("automations_webhook must fail while locked")
        ));
        assert!(locked_err(
            super::automations_workspace(app.state(), app.state(), bot.id.clone()).unwrap_err()
        ));
        assert!(locked_err(
            super::delete_bot(app.handle(), app.state(), app.state(), &bot.id).unwrap_err()
        ));

        // Nothing was mutated while locked.
        assert_eq!(engine.list().len(), 1);
        assert!(!engine.list()[0].spec.paused);
        assert_eq!(engine.memory(&bot.id).unwrap(), "orig");
    }

    #[test]
    fn routing_allows_agy_in_non_ask_modes_and_keeps_legacy_acp_ask_only() {
        assert_eq!(
            super::routing_allowed_agents(Some(super::chat::Permission::Yolo), Some(false)),
            vec!["claude", "codex", "agy"]
        );
        assert_eq!(
            super::routing_allowed_agents(Some(super::chat::Permission::Edit), Some(false)),
            vec!["claude", "codex", "agy"]
        );
        assert_eq!(
            super::routing_allowed_agents(Some(super::chat::Permission::Read), Some(false)),
            vec!["claude", "codex", "agy"]
        );
        assert_eq!(
            super::routing_allowed_agents(Some(super::chat::Permission::Ask), Some(false)),
            vec!["claude", "codex", "gemini", "agy", "opencode"]
        );
        assert_eq!(
            super::routing_allowed_agents(Some(super::chat::Permission::Read), Some(true)),
            vec!["claude"]
        );
    }

    /// Both Claude accounts and Codex are at their limits, Antigravity is free, the bot has YOLO. Auto once could not
    /// take Antigravity there, so the message was left without an answer.
    #[test]
    fn with_yolo_auto_goes_to_antigravity_when_claude_and_codex_are_spent() {
        use super::router::{default_rules, profile_from_prompt, route, Availability};
        let said = "zapisz rutynę: raz dziennie analizuj logi i pisz raport";
        let with = |allowed: &[&str]| {
            let all = [("claude", vec!["claude-default", "firma2"]), ("codex", vec!["codex-default"]), ("agy", vec!["agy-default"])];
            let av = Availability {
                installed: allowed.iter().map(|a| a.to_string()).collect(),
                accounts: all.into_iter().filter(|(a, _)| allowed.contains(a)).map(|(a, ids)| (a.to_string(), ids.into_iter().map(String::from).collect())).collect(),
                spent: [
                    ("account:claude-default", "limit 5h wyczerpany do 23.12 18:00"),
                    ("account:firma2", "limit 7d wyczerpany do 25.12 23:00"),
                    ("account:codex-default", "wykorzystany limit konta (7d)"),
                ].into_iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            };
            route(&profile_from_prompt(said), &default_rules(), &av, &["account:claude-default".into(), "account:firma2".into()])
        };
        let why = with(&["claude", "codex"]).unwrap_err();
        assert_eq!(why, "Brak dostępnego agenta: claude (claude-default): limit 5h wyczerpany do 23.12 18:00; claude (firma2): limit 7d wyczerpany do 25.12 23:00; codex (codex-default): wykorzystany limit konta (7d)");
        let allowed = super::routing_allowed_agents(Some(super::chat::Permission::Yolo), Some(false));
        assert_eq!(with(&allowed).unwrap().account_id, "agy-default");
    }

    #[test]
    fn phone_call_agent_resolution_preserves_requested_agent_and_never_substitutes_claude() {
        use super::chat::Agent;
        assert_eq!(super::resolve_phone_call_agent(None, false).unwrap().0, Agent::Claude);
        assert_eq!(super::resolve_phone_call_agent(Some("claude"), false).unwrap().2, "claude");
        assert_eq!(
            super::resolve_phone_call_agent(Some("codex"), false).unwrap(),
            (Agent::Codex, "codex".into(), "codex")
        );
        assert_eq!(
            super::resolve_phone_call_agent(Some("gemini"), false).unwrap(),
            (Agent::Gemini, "gemini".into(), "gemini")
        );
        assert_eq!(
            super::resolve_phone_call_agent(Some("agy"), true).unwrap(),
            (Agent::Gemini, "agy".into(), "agy")
        );
        assert!(super::resolve_phone_call_agent(Some("agy"), false).is_err());
        assert_eq!(
            super::resolve_phone_call_agent(Some("opencode"), false).unwrap(),
            (Agent::Opencode, "opencode".into(), "opencode")
        );
        assert!(super::resolve_phone_call_agent(Some("unknown-agent"), false).is_err());
    }

    #[test]
    fn confirms_quit_without_tmux_when_sessions_are_open() {
        assert!(super::should_confirm_quit(false, 1, 0));
        assert!(super::should_confirm_quit(false, 3, 0));
        assert!(!super::should_confirm_quit(false, 0, 0));
        assert!(!super::should_confirm_quit(true, 1, 0));
        assert!(!super::should_confirm_quit(true, 0, 0));
    }

    #[test]
    fn confirms_quit_when_a_file_has_unsaved_changes() {
        assert!(super::should_confirm_quit(true, 0, 1));
    }
}

/// WebView2 deadlocks if the IPC callback waits for a new view on the UI thread.
#[test]
fn webview_creation_dispatches_off_the_ipc_thread() {
    for (source, commands) in [
        (include_str!("lib.rs"), "open_preview preview_file file_panel_preview open_session_window"),
        (include_str!("native_browser.rs"), "native_browser_open_tab native_browser_select_session native_browser_navigate"),
    ] {
        for name in commands.split_whitespace() {
            let (before, _) = source.split_once(&format!("fn {name}(")).unwrap();
            let attr = before.trim_end().trim_end_matches("pub").trim_end();
            assert!(attr.ends_with("#[tauri::command(async)]"), "{name}");
        }
    }
}
