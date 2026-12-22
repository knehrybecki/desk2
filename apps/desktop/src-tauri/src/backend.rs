//! Where sessions live: tmux on macOS and Linux (they outlive desk), or
//! desk's own pseudo terminals on Windows (see native.rs; they end with desk).
//! Without tmux in PATH desk runs the tmux it ships (see `tmux::find`); with
//! none at all macOS and Linux use the native backend too, and the window says
//! so. `DESK_NATIVE_SESSIONS=1` picks it for testing.

use crate::native::Native;
use crate::pty::{PtyExit, PtyManager};
use crate::tmux::{SessionInfo, Tmux};
use std::path::Path;
use std::sync::Arc;
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Emitter, Manager};

pub enum Backend {
    Tmux { tmux: Tmux, ptys: PtyManager },
    Native(Native),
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
            return Ok(Self::Native(Native::new(Arc::new(move |slug, ids| {
                if let Some(mcp) = app.try_state::<crate::mcp::AppMcp>() {
                    mcp.0.unregister_session(slug);
                }
                for id in ids {
                    let slug = slug.to_string();
                    let _ = app.emit("pty-exit", PtyExit { id, slug });
                }
            }))));
        };
        Ok(Self::Tmux {
            tmux: Tmux::new(support_dir, bin)?,
            ptys: PtyManager::default(),
        })
    }

    /// Sessions survive closing desk (tmux) or end with it (native).
    pub fn persistent(&self) -> bool {
        matches!(self, Self::Tmux { .. })
    }

    /// macOS or Linux without tmux: sessions end with desk until it is installed.
    pub fn tmux_missing(&self) -> bool {
        !cfg!(windows) && !self.persistent() && !native_by_choice()
    }

    pub fn list(&self) -> Vec<SessionInfo> {
        match self {
            Self::Tmux { tmux, .. } => tmux.list_sessions(),
            Self::Native(n) => n.list(),
        }
    }

    /// The first process of every session.
    pub fn pids(&self) -> Vec<(String, u32)> {
        match self {
            Self::Tmux { tmux, .. } => tmux.pids(),
            Self::Native(n) => n.pids(),
        }
    }

    pub fn has(&self, slug: &str) -> bool {
        match self {
            Self::Tmux { tmux, .. } => tmux.has_session(slug),
            Self::Native(n) => n.has(slug),
        }
    }

    pub fn file_panel_base(&self, slug: &str) -> Option<String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.file_panel_base(slug),
            Self::Native(native) => native.file_panel_base(slug),
        }
    }

    /// Start agent `id` (command `command`) in `dir` as session `slug`.
    #[allow(clippy::too_many_arguments)]
    pub fn start(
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
    ) -> Result<(), String> {
        if let Some((_, api_account)) = env.iter().find(|(k, _)| *k == "DESK_API_ACCOUNT") {
            let argv = crate::accounts::api_keys::launcher_argv(&crate::env::support_dir(), api_account, id, command, hooks_settings, mcp_config)?;
            return match self {
                Self::Tmux { tmux, .. } => {
                    let script = format!("{}; exec {} -l", argv.iter().map(|v| crate::tmux::shell_quote(v)).collect::<Vec<_>>().join(" "), crate::tmux::shell_quote(&crate::env::user_shell()));
                    tmux.new_session(slug, dir, &script, env, id, instance, account)
                },
                Self::Native(n) => n.start(slug, dir, &argv, env, id, instance, account),
            };
        }
        match self {
            Self::Tmux { tmux, .. } => {
                let mut env = env.to_vec();
                let options = crate::mirror::launch::options(id, command);
                let command = if let Some((cmd, selector)) = &options {
                    env.push(("DESK_MIRROR_ID", selector.clone()));
                    cmd.as_str()
                } else {
                    command
                };
                let script = crate::agents::launch_script_with_mcp(id, command, hooks_settings, mcp_config);
                tmux.new_session(slug, dir, &script, &env, id, instance, account)
            }
            Self::Native(n) => {
                let argv = crate::agents::launch_argv_with_mcp(id, command, hooks_settings, mcp_config);
                n.start(slug, dir, &argv, env, id, instance, account)
            }
        }
    }

    pub fn kill(&self, slug: &str) -> Result<(), String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.kill_session(slug),
            Self::Native(n) => n.kill(slug),
        }
    }

    /// Do not publish a headless owner while the previous CLI is still exiting.
    pub fn stop_for_chat(&self, slug: &str) -> Result<(), String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.stop_for_chat(slug),
            Self::Native(n) => {
                n.kill(slug)?;
                let start = std::time::Instant::now();
                while n.has(slug) {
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
            Self::Native(_) => Err("remote access needs tmux sessions".into()),
        }
    }

    /// History and cursor for a tile that is becoming visible again.
    pub fn capture_restore(&self, slug: &str) -> Result<crate::tmux::PaneRestore, String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.capture_restore(slug),
            Self::Native(n) => n.capture_restore(slug),
        }
    }

    pub fn send_text(&self, slug: &str, text: &str) -> Result<(), String> {
        match self {
            Self::Tmux { tmux, .. } => tmux.send_text(slug, text),
            Self::Native(_) => Err("remote access needs tmux sessions".into()),
        }
    }

    pub(crate) fn chat_tmux(&self) -> Result<&Tmux, String> {
        match self {
            Self::Tmux { tmux, .. } => Ok(tmux),
            Self::Native(_) => Err("mirror-unavailable".into()),
        }
    }

    /// Paste into a session's agent pane by slug (conversation handoff).
    pub fn paste_text(&self, slug: &str, text: &str) -> Result<(), String> {
        let tmux = self.chat_tmux()?;
        let pane = tmux.chat_pane(slug, &crate::env::home())?;
        tmux.paste_text(&pane, text)
    }

    pub(crate) fn call_tmux(&self) -> Result<&Tmux, String> {
        match self {
            Self::Tmux { tmux, .. } => Ok(tmux),
            Self::Native(_) => Err("Połączenia z działającą sesją wymagają tmux.".into()),
        }
    }

    /// Legacy classification is shared; do not reconfigure a stable server
    /// already serving another Desk client.
    pub fn prepare_startup(&self, agents: &[String], menu: bool, shared_socket: bool) {
        if let Self::Tmux { tmux, .. } = self {
            tmux.retag_untagged(agents);
            tmux.clean_global_env();
            tmux.prepare_startup(menu, shared_socket);
        }
    }

    /// See `Tmux::reload_config`.
    pub fn reload_config(&self, menu: bool) {
        if let Backend::Tmux { tmux, .. } = self {
            tmux.reload_config(menu);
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
            Self::Native(n) => n.attach(
                slug,
                cols,
                rows,
                Box::new(move |bytes| on_data.send(Response::new(bytes)).is_ok()),
            ),
        }
    }

    pub fn write(&self, id: u32, data: &[u8]) -> Result<(), String> {
        match self {
            Self::Tmux { ptys, .. } => ptys.write(id, data),
            Self::Native(n) => n.write(id, data),
        }
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<(), String> {
        match self {
            Self::Tmux { ptys, .. } => ptys.resize(id, cols, rows),
            Self::Native(n) => n.resize(id, cols, rows),
        }
    }

    /// Close a tile; the session keeps running.
    pub fn close(&self, id: u32) {
        match self {
            Self::Tmux { ptys, .. } => ptys.close(id),
            Self::Native(n) => n.detach(id),
        }
    }

    /// desk is quitting: tmux sessions stay, native ones end.
    pub fn shutdown(&self) {
        match self {
            Self::Tmux { ptys, .. } => ptys.close_all(),
            Self::Native(n) => n.kill_all(),
        }
    }
}

fn native_by_choice() -> bool {
    std::env::var_os("DESK_NATIVE_SESSIONS").is_some_and(|v| v == "1")
}
