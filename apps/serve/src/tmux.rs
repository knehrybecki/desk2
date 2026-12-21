//! Sessions are tmux sessions on a private socket: they keep running when
//! every client disconnects, and any number of clients can attach at once.
use serde::{Deserialize, Serialize};
use std::process::Stdio;
use tokio::process::Command;

#[derive(Clone, Debug)]
pub struct Tmux {
    pub bin: String,
    pub socket: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub created: u64,
    pub attached: u32,
    pub cwd: String,
    pub command: String,
}

pub fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 48 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Keys a remote client may press besides literal text.
pub fn allowed_key(key: &str) -> bool {
    matches!(
        key,
        "Enter" | "Tab" | "BSpace" | "Escape" | "Up" | "Down" | "Left" | "Right" | "Home" | "End" | "PageUp" | "PageDown" | "C-c" | "C-d" | "C-z" | "C-l" | "C-a" | "C-e" | "C-r"
    )
}

impl Tmux {
    pub fn from_env() -> Self {
        Self {
            bin: std::env::var("DESK_SERVE_TMUX").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "tmux".into()),
            socket: std::env::var("DESK_SERVE_SOCKET").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "desk-serve".into()),
        }
    }
    fn cmd(&self) -> Command {
        let mut c = Command::new(&self.bin);
        c.arg("-L").arg(&self.socket).stdin(Stdio::null());
        c
    }
    async fn run(&self, args: &[&str]) -> Result<String, String> {
        let out = self.cmd().args(args).output().await.map_err(|e| format!("tmux: {e}"))?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }
    pub async fn list(&self) -> Vec<SessionInfo> {
        let fmt = "#{session_name}\t#{session_created}\t#{session_attached}\t#{pane_current_path}\t#{pane_current_command}";
        let Ok(text) = self.run(&["list-sessions", "-F", fmt]).await else { return vec![] };
        text.lines()
            .filter_map(|l| {
                let p: Vec<&str> = l.split('\t').collect();
                (p.len() == 5).then(|| SessionInfo {
                    id: p[0].into(),
                    created: p[1].parse().unwrap_or(0),
                    attached: p[2].parse().unwrap_or(0),
                    cwd: p[3].into(),
                    command: p[4].into(),
                })
            })
            .collect()
    }
    pub async fn exists(&self, name: &str) -> bool {
        valid_name(name) && self.run(&["has-session", "-t", &format!("={name}")]).await.is_ok()
    }
    pub async fn create(&self, name: &str, cwd: Option<&str>, command: Option<&str>) -> Result<(), String> {
        if !valid_name(name) {
            return Err("Nieprawidłowa nazwa sesji.".into());
        }
        if self.exists(name).await {
            return Err("Sesja o tej nazwie już istnieje.".into());
        }
        let mut args = vec!["new-session", "-d", "-x", "200", "-y", "50", "-s", name];
        if let Some(c) = cwd.filter(|c| !c.is_empty()) {
            args.extend(["-c", c]);
        }
        if let Some(c) = command.filter(|c| !c.is_empty()) {
            args.push(c);
        }
        self.run(&args).await.map(|_| ())
    }
    pub async fn kill(&self, name: &str) -> Result<(), String> {
        if !valid_name(name) {
            return Err("Nieprawidłowa nazwa sesji.".into());
        }
        self.run(&["kill-session", "-t", &format!("={name}")]).await.map(|_| ())
    }
    /// Current screen with colours (escape sequences), joined wrapped lines.
    pub async fn capture(&self, name: &str) -> Result<String, String> {
        if !valid_name(name) {
            return Err("Nieprawidłowa nazwa sesji.".into());
        }
        self.run(&["capture-pane", "-p", "-e", "-J", "-t", &format!("={name}:")]).await
    }
    pub async fn send_text(&self, name: &str, text: &str) -> Result<(), String> {
        if !valid_name(name) {
            return Err("Nieprawidłowa nazwa sesji.".into());
        }
        self.run(&["send-keys", "-t", &format!("={name}:"), "-l", "--", text]).await.map(|_| ())
    }
    pub async fn send_key(&self, name: &str, key: &str) -> Result<(), String> {
        if !valid_name(name) || !allowed_key(key) {
            return Err("Nieprawidłowy klawisz.".into());
        }
        self.run(&["send-keys", "-t", &format!("={name}:"), key]).await.map(|_| ())
    }
    pub async fn kill_server(&self) {
        let _ = self.run(&["kill-server"]).await;
    }
}
