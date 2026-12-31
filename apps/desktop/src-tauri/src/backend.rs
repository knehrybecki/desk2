//! Where sessions live: tmux on macOS and Linux (they outlive desk), or
//! desk's own pseudo terminals on Windows (see native.rs; they end with desk).
//! Without tmux in PATH desk runs the tmux it ships (see `tmux::find`); with
//! none at all macOS and Linux use the native backend too, and the window says
//! so. `DESK_NATIVE_SESSIONS=1` picks it for testing.

use crate::agents::Absent;
use crate::native::Native;
use crate::pty::{PtyExit, PtyManager};
use crate::tmux::{SessionInfo, Tmux};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Emitter, Manager};

/// PTY ids handed out by a tmux backend enabled after startup start here so they
/// never collide with ids already allocated by the native PTY backend.
const UPGRADED_PTY_START: u32 = 1_000_000;

pub enum Backend {
    Tmux {
        tmux: Tmux,
        ptys: PtyManager,
    },
    Native {
        native: Native,
        support_dir: PathBuf,
        tmux_menu: AtomicBool,
        /// Populated without restart when the user installs `tmux` while Desk is running.
        tmux: RwLock<Option<Arc<(Tmux, PtyManager)>>>,
    },
}

impl Backend {
    pub fn new(app: &AppHandle, support_dir: &Path) -> std::io::Result<Self> {
        let tmux = if cfg!(windows) || native_by_choice() {
            None
        } else {
            crate::tmux::find(support_dir)
        };
        let Some(bin) = tmux else {
            let app = app.clone();
            return Ok(Self::Native {
                native: Native::new(Arc::new(move |slug, ids| {
                    if let Some(mcp) = app.try_state::<crate::mcp::AppMcp>() {
                        mcp.0.unregister_session(slug);
                    }
                    for id in ids {
                        let slug = slug.to_string();
                        let _ = app.emit("pty-exit", PtyExit { id, slug });
                    }
                })),
                support_dir: support_dir.to_path_buf(),
                tmux_menu: AtomicBool::new(false),
                tmux: RwLock::new(None),
            });
        };
        Ok(Self::Tmux {
            tmux: Tmux::new(support_dir, bin)?,
            ptys: PtyManager::default(),
        })
    }

    /// Test helper: native-only backend that never probes for tmux.
    #[cfg(test)]
    pub fn native_for_test(native: Native) -> Self {
        Self::Native {
            native,
            support_dir: PathBuf::new(),
            tmux_menu: AtomicBool::new(false),
            tmux: RwLock::new(None),
        }
    }

    /// Returns the active tmux instance if tmux was ready at startup or upgraded since.
    pub fn active_tmux(&self) -> Option<Tmux> {
        match self {
            Self::Tmux { tmux, .. } => Some(tmux.clone()),
            Self::Native { .. } => self.upgraded().map(|p| p.0.clone()),
        }
    }

    /// Returns the active tmux pair if tmux was present at startup or has been installed since.
    fn upgraded(&self) -> Option<Arc<(Tmux, PtyManager)>> {
        match self {
            Self::Tmux { .. } => None,
            Self::Native { tmux, .. } => tmux.read().unwrap_or_else(|e| e.into_inner()).clone(),
        }
    }

    /// Re-probes `tmux::find` on macOS/Linux when Desk started without tmux, enabling tmux in-place.
    fn ensure_tmux(&self) -> Option<Tmux> {
        match self {
            Self::Tmux { tmux, .. } => Some(tmux.clone()),
            Self::Native { support_dir, tmux_menu, tmux, .. } => {
                if cfg!(windows) || native_by_choice() || support_dir.as_os_str().is_empty() {
                    return None;
                }
                if let Some(pair) = tmux.read().unwrap_or_else(|e| e.into_inner()).as_ref() {
                    return Some(pair.0.clone());
                }
                let bin = crate::tmux::find(support_dir)?;
                let mut guard = tmux.write().unwrap_or_else(|e| e.into_inner());
                if let Some(pair) = guard.as_ref() {
                    return Some(pair.0.clone());
                }
                let t = Tmux::new(support_dir, bin).ok()?;
                t.clean_global_env();
                t.prepare_startup(tmux_menu.load(Ordering::Relaxed), !crate::env::is_dev());
                let pair = Arc::new((t.clone(), PtyManager::with_start_id(UPGRADED_PTY_START)));
                *guard = Some(pair);
                Some(t)
            }
        }
    }

    /// Sessions survive closing desk (tmux) or end with it (native).
    pub fn persistent(&self) -> bool {
        self.ensure_tmux().is_some()
    }

    /// macOS or Linux without tmux: sessions end with desk until it is installed.
    pub fn tmux_missing(&self) -> bool {
        !cfg!(windows) && !native_by_choice() && self.ensure_tmux().is_none()
    }

    pub fn list(&self) -> Vec<SessionInfo> {
        match self {
            Self::Tmux { tmux, .. } => tmux.list_sessions(),
            Self::Native { native, .. } => {
                let mut out = native.list();
                if let Some(pair) = self.upgraded() {
                    for s in pair.0.list_sessions() {
                        if !out.iter().any(|x| x.slug == s.slug) {
                            out.push(s);
                        }
                    }
                }
                out
            }
        }
    }

    /// The first process of every session.
    pub fn pids(&self) -> Vec<(String, u32)> {
        match self {
            Self::Tmux { tmux, .. } => tmux.pids(),
            Self::Native { native, .. } => {
                let mut out = native.pids();
                if let Some(pair) = self.upgraded() {
                    out.extend(pair.0.pids());
                }
                out
            }
        }
    }

    pub fn has(&self, slug: &str) -> bool {
        match self {
            Self::Tmux { tmux, .. } => tmux.has_session(slug),
            Self::Native { native, .. } => native.has(slug) || self.upgraded().is_some_and(|p| p.0.has_session(slug)),
        }
    }

    pub fn file_panel_base(&self, slug: &str) -> Option<String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.file_panel_base(slug),
            Self::Native { native, .. } => {
                if native.has(slug) {
                    native.file_panel_base(slug)
                } else {
                    self.upgraded().and_then(|p| p.0.file_panel_base(slug))
                }
            }
        }
    }

    /// Start agent `id` (command `command`) in `dir` as session `slug`.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn start(
        &self,
        slug: &str,
        dir: &Path,
        id: &str,
        command: &str,
        hooks_settings: &Path,
        mcp_config: Option<&Path>,
        env: &[(&str, String)],
        instance: u32,
        account: &str,
        absent: Absent,
    ) -> Result<(), String> {
        if let Some(tmux) = self.ensure_tmux() {
            return start_in_tmux(&tmux, slug, dir, id, command, hooks_settings, mcp_config, env, instance, account, absent);
        }
        let Self::Native { native, .. } = self else { unreachable!() };
        start_in_native(native, slug, dir, id, command, hooks_settings, mcp_config, env, instance, account, absent)
    }

    pub fn kill(&self, slug: &str) -> Result<(), String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.kill_session(slug),
            Self::Native { native, .. } => {
                if native.has(slug) {
                    native.kill(slug)
                } else if let Some(pair) = self.upgraded() {
                    pair.0.kill_session(slug)
                } else {
                    native.kill(slug)
                }
            }
        }
    }

    /// Do not publish a headless owner while the previous CLI is still exiting.
    pub fn stop_for_chat(&self, slug: &str) -> Result<(), String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.stop_for_chat(slug),
            Self::Native { native, .. } => {
                if !native.has(slug)
                    && let Some(pair) = self.upgraded()
                {
                    return pair.0.stop_for_chat(slug);
                }
                native.kill(slug)?;
                let start = std::time::Instant::now();
                while native.has(slug) {
                    if start.elapsed().as_secs() >= 5 { return Err("Terminal did not exit".into()); }
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
                Ok(())
            }
        }
    }

    /// Remote access works on tmux sessions only; native ones have no
    /// scrollback or key injection by slug.
    pub fn capture(&self, slug: &str, lines: u32) -> Result<String, String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.capture(slug, lines),
            Self::Native { native, .. } => {
                if !native.has(slug)
                    && let Some(tmux) = self.ensure_tmux()
                {
                    return tmux.capture(slug, lines);
                }
                Err("remote access needs tmux sessions".into())
            }
        }
    }

    /// History and cursor for a tile that is becoming visible again.
    pub fn capture_restore(&self, slug: &str) -> Result<crate::tmux::PaneRestore, String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.capture_restore(slug),
            Self::Native { native, .. } => {
                if !native.has(slug)
                    && let Some(pair) = self.upgraded()
                {
                    return pair.0.capture_restore(slug);
                }
                native.capture_restore(slug)
            }
        }
    }

    pub fn send_text(&self, slug: &str, text: &str) -> Result<(), String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.send_text(slug, text),
            Self::Native { native, .. } => {
                if !native.has(slug)
                    && let Some(tmux) = self.ensure_tmux()
                {
                    return tmux.send_text(slug, text);
                }
                Err("remote access needs tmux sessions".into())
            }
        }
    }

    pub(crate) fn chat_tmux(&self) -> Result<Tmux, String> {
        self.ensure_tmux().ok_or_else(|| "mirror-unavailable".into())
    }

    /// Paste into a session's agent pane by slug (conversation handoff).
    pub fn paste_text(&self, slug: &str, text: &str) -> Result<(), String> {
        let tmux = self.chat_tmux()?;
        let pane = tmux.chat_pane(slug, &crate::env::home())?;
        tmux.paste_text(&pane, text)
    }

    pub(crate) fn call_tmux(&self) -> Result<Tmux, String> {
        self.ensure_tmux().ok_or_else(|| "Połączenia z działającą sesją wymagają tmux.".into())
    }

    /// Legacy classification is shared; do not reconfigure a stable server
    /// already serving another Desk client.
    pub fn prepare_startup(&self, agents: &[String], menu: bool, shared_socket: bool) {
        match self {
            Self::Tmux { tmux, .. } => {
                tmux.retag_untagged(agents);
                tmux.clean_global_env();
                tmux.prepare_startup(menu, shared_socket);
            }
            Self::Native { tmux_menu, .. } => {
                tmux_menu.store(menu, Ordering::Relaxed);
                if let Some(pair) = self.upgraded() {
                    pair.0.retag_untagged(agents);
                    pair.0.clean_global_env();
                    pair.0.prepare_startup(menu, shared_socket);
                }
            }
        }
    }

    /// See `Tmux::reload_config`.
    pub fn reload_config(&self, menu: bool) {
        match self {
            Self::Tmux { tmux, .. } => tmux.reload_config(menu),
            Self::Native { tmux_menu, .. } => {
                tmux_menu.store(menu, Ordering::Relaxed);
                if let Some(pair) = self.upgraded() {
                    pair.0.reload_config(menu);
                }
            }
        }
    }

    pub fn attach(
        &self,
        app: AppHandle,
        slug: &str,
        cols: u16,
        rows: u16,
        on_data: Channel<Response>,
    ) -> Result<u32, String> {
        match self {
            Self::Tmux { tmux, ptys } => ptys.attach(app, tmux, slug, cols, rows, on_data),
            Self::Native { native, .. } => {
                if !native.has(slug)
                    && let Some(pair) = self.upgraded()
                {
                    return pair.1.attach(app, &pair.0, slug, cols, rows, on_data);
                }
                native.attach(
                    slug,
                    cols,
                    rows,
                    Box::new(move |bytes| on_data.send(Response::new(bytes)).is_ok()),
                )
            }
        }
    }

    pub fn write(&self, id: u32, data: &[u8]) -> Result<(), String> {
        match self {
            Self::Tmux { ptys, .. } => ptys.write(id, data),
            Self::Native { native, .. } => {
                if id >= UPGRADED_PTY_START
                    && let Some(pair) = self.upgraded()
                {
                    return pair.1.write(id, data);
                }
                native.write(id, data)
            }
        }
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<(), String> {
        match self {
            Self::Tmux { ptys, .. } => ptys.resize(id, cols, rows),
            Self::Native { native, .. } => {
                if id >= UPGRADED_PTY_START
                    && let Some(pair) = self.upgraded()
                {
                    return pair.1.resize(id, cols, rows);
                }
                native.resize(id, cols, rows)
            }
        }
    }

    /// Close a tile; the session keeps running.
    pub fn close(&self, id: u32) {
        match self {
            Self::Tmux { ptys, .. } => ptys.close(id),
            Self::Native { native, .. } => {
                if id >= UPGRADED_PTY_START
                    && let Some(pair) = self.upgraded()
                {
                    pair.1.close(id);
                } else {
                    native.detach(id);
                }
            }
        }
    }

    /// desk is quitting: tmux sessions stay, native ones end.
    pub fn shutdown(&self) {
        match self {
            Self::Tmux { ptys, .. } => ptys.close_all(),
            Self::Native { native, .. } => {
                if let Some(pair) = self.upgraded() {
                    pair.1.close_all();
                }
                native.kill_all();
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn start_in_tmux(
    tmux: &Tmux,
    slug: &str,
    dir: &Path,
    id: &str,
    command: &str,
    hooks_settings: &Path,
    mcp_config: Option<&Path>,
    env: &[(&str, String)],
    instance: u32,
    account: &str,
    absent: Absent,
) -> Result<(), String> {
    if let Some((_, api_account)) = env.iter().find(|(k, _)| *k == "DESK_API_ACCOUNT") {
        let argv = crate::accounts::api_keys::launcher_argv(&crate::env::support_dir(), api_account, id, command, hooks_settings, mcp_config)?;
        let script = format!(
            "{}; exec {} -l",
            argv.iter().map(|v| crate::tmux::shell_quote(v)).collect::<Vec<_>>().join(" "),
            crate::tmux::shell_quote(&crate::env::user_shell())
        );
        let script = crate::heavy::shims::wrap_terminal_script(&script, env);
        return tmux.new_session(slug, dir, &script, env, id, instance, account);
    }
    let mut env = env.to_vec();
    let options = crate::mirror::launch::options(id, command);
    let command = if let Some((cmd, selector)) = &options {
        env.push(("DESK_MIRROR_ID", selector.clone()));
        cmd.as_str()
    } else {
        command
    };
    let script = crate::agents::launch_script_with_mcp(id, command, hooks_settings, mcp_config, dir, absent);
    let script = crate::heavy::shims::wrap_terminal_script(&script, &env);
    tmux.new_session(slug, dir, &script, &env, id, instance, account)
}

#[allow(clippy::too_many_arguments)]
fn start_in_native(
    native: &Native,
    slug: &str,
    dir: &Path,
    id: &str,
    command: &str,
    hooks_settings: &Path,
    mcp_config: Option<&Path>,
    env: &[(&str, String)],
    instance: u32,
    account: &str,
    absent: Absent,
) -> Result<(), String> {
    if let Some((_, api_account)) = env.iter().find(|(k, _)| *k == "DESK_API_ACCOUNT") {
        let argv = crate::accounts::api_keys::launcher_argv(&crate::env::support_dir(), api_account, id, command, hooks_settings, mcp_config)?;
        return native.start(slug, dir, &argv, env, id, instance, account);
    }
    let mut argv = crate::agents::launch_argv_with_mcp(id, command, hooks_settings, mcp_config, dir, absent);
    if argv.len() == 3 && argv[1] == "-lc" {
        argv[2] = crate::heavy::shims::wrap_terminal_script(&argv[2], env);
    }
    native.start(slug, dir, &argv, env, id, instance, account)
}

fn native_by_choice() -> bool {
    std::env::var_os("DESK_NATIVE_SESSIONS").is_some_and(|v| v == "1")
}
