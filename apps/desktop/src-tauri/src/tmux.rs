//! tmux on a private socket (`tmux -L desk`) with desk's own config file, so the
//! user's tmux server and ~/.tmux.conf are never touched. One session per project.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};

pub const SOCKET: &str = crate::env::STABLE_TMUX_SOCKET;

const CONF: &str = "\
# Written by desk on every start; edits are overwritten.
set -g prefix None
unbind C-b
set -g status off
set -g mouse on
set -s escape-time 0
set -g history-limit 50000
set -g default-terminal tmux-256color
# Disable DECSET 2026 synchronized output (new in tmux 3.8) and keep terminal
# colours on tmux 3.8+ so xterm.js renders the same way as on tmux 3.6b.
# A config reload starts from tmux's defaults and removes old copies of this entry.
set -su terminal-features
set -as terminal-features 'xterm-256color:RGB:extkeys:clipboard:sync@'
%if \"#{m/r:^3\\.[89]|^3\\.[0-9][0-9]|^[4-9]\\.,#{version}}\"
set -s theme terminal
%endif
set -s extended-keys on
set -g allow-passthrough on
set -g focus-events on
set -g set-clipboard on
set -g window-size latest
set -g aggressive-resize on
set -g remain-on-exit off
# Right click goes to a program that uses the mouse (vim...), not to tmux's
# menus (split, swap, kill...): desk lays out its tiles itself. Options can
# turn them on: tmux's own bindings are then appended below.
bind -n MouseDown3Pane if -F -t = \"#{mouse_any_flag}\" { select-pane -t = ; send-keys -M }
unbind -n M-MouseDown3Pane
unbind -n MouseDown3Status
unbind -n M-MouseDown3Status
unbind -n MouseDown3StatusLeft
unbind -n M-MouseDown3StatusLeft
";

/// The `list-keys` lines that bind a right click (`bind-key -T root
/// MouseDown3Pane ...`), each one a command `source-file` takes back. Their
/// menus get `-O`: tmux's own close on the first mouse move without a button
/// held, and the terminal reports moves while a menu is up.
fn right_click_bindings(list_keys: &str) -> String {
    list_keys
        .lines()
        .filter(|l| l.split_whitespace().nth(3).is_some_and(|k| k.contains("MouseDown3")))
        .map(|l| format!("{}\n", l.replace("display-menu ", "display-menu -O ")))
        .collect()
}

/// Snapshot used to rebuild a background terminal when its tab is shown again.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneRestore {
    pub ansi: String,
    pub cursor_x: u16,
    pub cursor_y: u16,
    pub cols: u16,
    pub rows: u16,
    pub alternate: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub slug: String,
    pub path: String,
    /// Agent id (`claude`, `codex`, ...); sessions from before agents existed are `claude`.
    pub agent: String,
    /// 0 for the main session of a project+agent, 1.. for sub-sessions.
    pub instance: u32,
    /// Account id (`claude-default`, `claude-work`, ...); empty when unset or legacy.
    pub account: String,
}

/// Pin the mirror to a particular launch, even if a slug gets reused.
/// Only the selector and the relevant account root are read from tmux.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ChatPane {
    pub id: String,
    pub pid: u32,
    pub agent: String,
    pub cwd: PathBuf,
    pub created: i64,
    pub selector: String,
    pub root: PathBuf,
    pub account: String,
}

/// A session in one line: whose it is, when its pane last changed (Unix seconds) and its title.
#[derive(Clone, Debug)]
pub(crate) struct Shown {
    pub slug: String,
    pub agent: String,
    pub active: i64,
    pub title: String,
}

/// What a pane shows: the visible rows, the cursor in them, and whether the agent still runs there.
#[derive(Clone, Debug, Default)]
pub(crate) struct ChatLook {
    pub title: String,
    pub screen: String,
    pub row: usize,
    pub col: usize,
    pub runs: bool,
}

impl ChatPane {
    fn accepts(&self, current: &str) -> bool {
        match self.agent.as_str() {
            "claude" => is_claude_process_name(current),
            "codex" if current == "codex" || current.starts_with("codex-aarch64-") || current.starts_with("codex-x86_64-") => true,
            "gemini" if current == "gemini" => true,
            "agy" | "antigravity" => current == "agy",
            // A bare node process is insufficient. Verify the pane's original
            // launch shell is still running this CLI, before its exec of a login shell.
            "codex" | "gemini" if current == "node" && !self.selector.is_empty() => {
                let flag = if self.agent == "gemini" {
                    format!("--session-id {}", self.selector)
                } else {
                    "tui.terminal_title=".into()
                };
                crate::background::command("ps").args(["-p", &self.pid.to_string(), "-o", "command=", "-ww"])
                    .output().is_ok_and(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).contains(&flag))
            }
            _ => false,
        }
    }
}

/// A tile runs `agent; exec $SHELL -l` without job control. An agent that does
/// not take the terminal's process group for itself (Codex does not) leaves the
/// launch shell as tmux's current command while it runs. Then the agent is the
/// shell's only direct child in the shell's own process group; a job started
/// later from the interactive shell has its own group and tmux names it itself.
pub(crate) fn foreground_name(pane_pid: u32, current: &str) -> String {
    if !is_shell(current) {
        return current.into();
    }
    match processes() {
        Ok(text) => agent_under(pane_pid, current, &text),
        Err(_) => current.into(),
    }
}

fn is_shell(current: &str) -> bool {
    matches!(current.trim_start_matches('-'), "zsh" | "bash" | "sh" | "fish" | "dash" | "ksh" | "tcsh")
}

/// Every process with its parent, group and name.
fn processes() -> Result<String, String> {
    let out = crate::background::command("ps").args(["-A", "-o", "pid=,ppid=,pgid=,comm="]).output().map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn agent_under(pane_pid: u32, current: &str, text: &str) -> String {
    let children: Vec<String> = text.lines().filter_map(|line| {
        let mut f = line.split_whitespace();
        let _pid = f.next()?;
        let ppid: u32 = f.next()?.parse().ok()?;
        let pgid: u32 = f.next()?.parse().ok()?;
        let comm = f.collect::<Vec<_>>().join(" ");
        (ppid == pane_pid && pgid == pane_pid).then(|| comm.rsplit('/').next().unwrap_or(&comm).to_string())
    }).collect();
    match children.as_slice() {
        [one] => one.clone(),
        _ => current.into(),
    }
}

#[derive(Clone)]
pub struct Tmux {
    conf: PathBuf,
    socket: String,
    /// `tmux` from PATH, or desk's own copy (see `find`).
    bin: PathBuf,
    /// Per-pane mutex so literal text + Enter (and single keys) never interleave.
    pane_locks: Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>,
    /// Answers about all sessions, shared by every part of Desk that asks (see `ask_shared`).
    recent: Arc<Recent>,
}

/// How long one answer about all sessions serves everybody. Many parts of Desk ask every second or two, and every
/// question is a new process that macOS checks: without this Desk started dozens of them a second.
const FRESH: std::time::Duration = std::time::Duration::from_millis(1500);

/// The last answers, by what was asked.
#[derive(Default)]
struct Recent(Mutex<HashMap<String, (std::time::Instant, String)>>);

impl Recent {
    /// An answer not older than `FRESH`, else a new one. Whoever asks meanwhile waits for it. A failure is not kept.
    fn get(&self, key: &str, read: impl FnOnce() -> Result<String, String>) -> Result<String, String> {
        let mut kept = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, text)) = kept.get(key)
            && at.elapsed() < FRESH
        {
            return Ok(text.clone());
        }
        kept.remove(key);
        // The age counts from before the question: what changed meanwhile may be missing in the answer.
        let at = std::time::Instant::now();
        let text = read()?;
        kept.insert(key.into(), (at, text.clone()));
        Ok(text)
    }

    fn forget(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

/// tmux's words for "nothing runs here": an empty list, which is an answer and not a failure.
fn no_server(error: &str) -> bool {
    error.starts_with("no server running on ")
        || (error.starts_with("error connecting to ") && error.ends_with("(No such file or directory)"))
}

/// Only reads, or types into a pane: the list of sessions stays as it was.
fn keeps_sessions(args: &[&str]) -> bool {
    matches!(args.first(), Some(&("list-sessions" | "list-panes" | "display-message" | "capture-pane" | "has-session"
        | "show-options" | "show-environment" | "send-keys" | "list-keys")))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CallPane {
    id: String,
    identity: String,
}

pub(crate) struct CallFrame {
    pub text: String,
    pub visible_start: usize,
    pub cursor: Option<usize>,
    pub cursor_column: usize,
    pub command: String,
}

/// The tmux to run: the one in PATH, else the one shipped inside desk (macOS
/// app, AppImage). That one runs from a copy in the data folder, so a tmux
/// server left running never runs from an app an update replaced or from an
/// AppImage that is no longer mounted. None: no tmux at all.
pub fn find(support_dir: &Path) -> Option<PathBuf> {
    let works = |bin: &Path| {
        crate::background::command(bin)
            .arg("-V")
            .output()
            .is_ok_and(|o| o.status.success())
    };
    if let Some(found) = crate::agents::which("tmux")
        && works(&found)
    {
        return Some(found);
    }
    if works(Path::new("tmux")) {
        return Some("tmux".into());
    }
    let bundled = std::env::current_exe().ok()?.with_file_name("tmux");
    let copy = install_copy(&bundled, support_dir)?;
    works(&copy).then_some(copy)
}

/// Desk 2's copy lives apart from the binary existing Desk 1 sessions may use.
fn install_copy(bundled: &Path, support_dir: &Path) -> Option<PathBuf> {
    let bytes = std::fs::read(bundled).ok()?;
    let copy = crate::env::runtime_dir(support_dir).join("bin").join("tmux");
    if std::fs::read(&copy).ok().as_deref() != Some(&bytes[..]) {
        std::fs::create_dir_all(copy.parent()?).ok()?;
        // Renamed into place: a running server keeps the file it started from.
        let new = copy.with_extension("new");
        std::fs::write(&new, &bytes).ok()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&new, std::fs::Permissions::from_mode(0o755)).ok()?;
        }
        std::fs::rename(&new, &copy).ok()?;
    }
    Some(copy)
}

impl Tmux {
    #[cfg(all(test, unix))]
    pub(crate) fn private_for_chat_test(dir: &Path) -> Self {
        Self {
            socket: format!("desk-tile-{}-{}", std::process::id(), rand::random::<u32>()),
            ..Self::new(dir, "tmux".into()).unwrap()
        }
    }

    pub fn new(support_dir: &Path, bin: PathBuf) -> std::io::Result<Self> {
        let runtime = crate::env::runtime_dir(support_dir);
        std::fs::create_dir_all(&runtime)?;
        let conf = runtime.join("tmux.conf");
        std::fs::write(&conf, CONF)?;
        Ok(Self {
            conf,
            socket: crate::env::tmux_socket().to_string(),
            bin,
            pane_locks: Arc::default(),
            recent: Arc::default(),
        })
    }

    /// Base command: `tmux -u -L desk -f <conf>`.
    pub fn command(&self) -> Command {
        // Whoever takes it may start or end a session with it.
        self.recent.forget();
        self.base()
    }

    fn base(&self) -> Command {
        let mut c = crate::background::command(&self.bin);
        c.arg("-u")
            .arg("-L")
            .arg(&self.socket)
            .arg("-f")
            .arg(&self.conf);
        c
    }

    fn run(&self, args: &[&str]) -> Result<String, String> {
        let out = crate::within::output(self.base().args(args), std::time::Duration::from_secs(30));
        if !keeps_sessions(args) {
            // Also after a failure: a part of it may have been done.
            self.recent.forget();
        }
        let out = out.map_err(|e| format!("tmux: {e}"))?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }

    /// A question about all sessions that many parts of Desk ask at the same time. Never for a check before typing.
    fn ask_shared(&self, args: &[&str]) -> Result<String, String> {
        self.recent.get(&args.join(" "), || self.run(args).or_else(|e| if no_server(&e) { Ok(String::new()) } else { Err(e) }))
    }

    pub fn list_sessions(&self) -> Vec<SessionInfo> {
        // No server yet means no sessions, not an error.
        self.ask_shared(&[
            "list-sessions",
            "-F",
            "#{session_name}\t#{@desk_path}\t#{session_path}\t#{@desk_agent}\t#{@desk_instance}\t#{@desk_account}",
        ])
        .map(|s| parse_sessions(&s))
        .unwrap_or_default()
    }

    /// What every session shows now, in one tmux call.
    pub(crate) fn shown(&self) -> Vec<Shown> {
        let out = self.ask_shared(&["list-sessions", "-F", "#{session_name}\t#{@desk_agent}\t#{window_activity}\t#{host}\t#{pane_title}"]).unwrap_or_default();
        out.lines().filter_map(|line| {
            let fields: Vec<_> = line.splitn(5, '\t').collect();
            let [slug, agent, active, host, title] = fields.as_slice() else { return None };
            Some(Shown {
                slug: slug.to_string(),
                agent: if agent.is_empty() { "claude" } else { agent }.to_string(),
                active: active.parse().unwrap_or_default(),
                // tmux names a pane after the computer until its program does.
                title: if title == host { String::new() } else { title.to_string() },
            })
        }).collect()
    }

    /// The first process of every pane, with its session.
    pub fn pids(&self) -> Vec<(String, u32)> {
        let out = self.ask_shared(&["list-panes", "-a", "-F", "#{session_name}\t#{pane_pid}"]).unwrap_or_default();
        out.lines().filter_map(|l| l.split_once('\t')).filter_map(|(slug, pid)| Some((slug.to_string(), pid.parse().ok()?))).collect()
    }

    fn write_config(&self, menu: bool) -> std::io::Result<()> {
        let mut text = CONF.to_string();
        if menu {
            text += &self.default_menus();
        }
        std::fs::write(&self.conf, text)
    }

    /// Prepare a config for the next new server, but leave the live stable
    /// socket's options alone on startup. Desk 1 may still be attached to it.
    pub fn prepare_startup(&self, menu: bool, shared_socket: bool) {
        if shared_socket {
            let _ = self.write_config(menu);
        } else {
            self.reload_config(menu);
        }
    }

    /// A change to Options explicitly updates the running tmux server too.
    pub fn reload_config(&self, menu: bool) {
        if self.write_config(menu).is_ok() {
            let conf = self.conf.display().to_string();
            let _ = self.run(&["source-file", &conf]); // no server yet: it starts with it
        }
    }

    /// tmux's own right-click bindings, from a throwaway server without a config.
    fn default_menus(&self) -> String {
        let scratch = format!("{}-defaults", self.socket);
        let out = crate::background::command(&self.bin)
            .args(["-f", "/dev/null", "-L", &scratch, "list-keys", "-T", "root"])
            .output();
        out.map(|o| right_click_bindings(&String::from_utf8_lossy(&o.stdout)))
            .unwrap_or_default()
    }

    /// Drop variables a server started by an older desk took from whatever
    /// started it (see `env::inherited_session_vars`): new sessions get the
    /// server's global environment.
    pub fn clean_global_env(&self) {
        let Ok(out) = self.run(&["show-environment", "-g"]) else {
            return; // no server yet: it starts from desk's cleaned environment
        };
        let vars: Vec<(&str, &str)> = out.lines().filter(|l| !l.starts_with('-')).map(|l| l.split_once('=').unwrap_or((l, ""))).collect();
        for name in crate::env::inherited_session_vars(vars.iter().map(|(name, _)| name.to_string())) {
            let _ = self.run(&["set-environment", "-g", "-u", &name]);
        }
        // Also of an AppImage that is gone by now: the server knows its folder.
        if cfg!(target_os = "linux") {
            for (name, value) in front_check::background::without_appimage(vars.iter().map(|(name, value)| (name.into(), value.into()))) {
                let (name, value) = (name.to_string_lossy(), value.as_ref().map(|value| value.to_string_lossy()));
                let _ = match &value {
                    Some(value) => self.run(&["set-environment", "-g", &name, value]),
                    None => self.run(&["set-environment", "-g", "-u", &name]),
                };
            }
        }
    }

    pub fn has_session(&self, slug: &str) -> bool {
        self.run(&["has-session", "-t", &format!("={slug}")])
            .is_ok()
    }

    pub fn file_panel_base(&self, slug: &str) -> Option<String> {
        self.run(&["show-options", "-qv", "-t", &format!("={slug}:"), "@desk_file_panel_base"])
            .ok()
            .map(|value| value.trim_end().to_string())
            .filter(|value| !value.is_empty())
    }

    /// Start `script` (see `agents::launch_script`) in a new detached session
    /// and tag it with the project path, agent, sub-session number and account.
    #[allow(clippy::too_many_arguments)]
    pub fn new_session(
        &self,
        slug: &str,
        cwd: &Path,
        script: &str,
        env: &[(&str, String)],
        agent: &str,
        instance: u32,
        account: &str,
    ) -> Result<(), String> {
        let shell = crate::env::user_shell();
        let cwd_s = cwd.display().to_string();
        let start_in = literal(&cwd_s);
        let env: Vec<String> = env.iter().map(|(k, v)| format!("{k}={v}")).collect();
        if self.is_asleep(slug) {
            let mut args: Vec<&str> = env.iter().flat_map(|e| ["-e", e.as_str()]).collect();
            args.extend([shell.as_str(), "-lc", script]);
            self.wake(slug, cwd, &args)?;
            return self.tag(slug, &cwd_s, agent, instance, account);
        }
        let mut args: Vec<&str> = vec![
            "new-session",
            "-d",
            "-s",
            slug,
            "-c",
            &start_in,
            "-x",
            "200",
            "-y",
            "50",
        ];
        for e in &env {
            args.extend(["-e", e]);
        }
        let plain = crate::agents::is_plain_shell(script);
        if plain {
            // The script would only start the same shell a second time.
            args.extend([shell.as_str(), "-li"]);
        } else {
            args.extend([shell.as_str(), "-lc", script]);
        }
        // An agent may write at once, so its starting point is read before it runs. A shell does not wait for git.
        let file_base = if plain { None } else { crate::file_panel::Baseline::capture(cwd) };
        // One call to tmux: the session is never seen without its tags.
        let target = format!("={slug}:");
        let instance = instance.to_string();
        args.push(";");
        args.extend(tag_args(&target, &cwd_s, agent, &instance, account));
        if let Err(e) = self.run(&args) {
            // An untagged session would later be taken for another one. One that was here before stays.
            if !e.starts_with("duplicate session") {
                let _ = self.kill_session(slug);
            }
            return Err(e);
        }
        if plain {
            let (tmux, cwd) = (self.clone(), cwd.to_path_buf());
            std::thread::spawn(move || tmux.keep_file_base(&target, crate::file_panel::Baseline::capture(&cwd)));
        } else {
            self.keep_file_base(&target, file_base);
        }
        Ok(())
    }

    fn keep_file_base(&self, target: &str, base: Option<String>) {
        if let Some(base) = base {
            let _ = self.run(&["set-option", "-t", target, "@desk_file_panel_base", &base]);
        }
    }

    /// Record what the session was started for (`list_sessions` reads it back).
    fn tag(
        &self,
        slug: &str,
        path: &str,
        agent: &str,
        instance: u32,
        account: &str,
    ) -> Result<(), String> {
        self.run(&tag_args(&format!("={slug}:"), path, agent, &instance.to_string(), account)).map(|_| ())
    }

    /// Tag sessions that lost their tags (desk 0.1 dev builds failed to set
    /// them): the agent and sub-session number are recovered from the name,
    /// older names without them are main Claude sessions.
    pub fn retag_untagged(&self, agents: &[String]) {
        let Ok(out) = self.run(&[
            "list-sessions",
            "-F",
            "#{session_name}\t#{@desk_path}\t#{session_path}\t#{@desk_account}",
        ]) else {
            return;
        };
        for line in out.lines() {
            let mut f = line.split('\t');
            let (Some(slug), Some(""), Some(path)) = (f.next(), f.next(), f.next()) else {
                continue;
            };
            let account = f.next().unwrap_or_default();
            let (agent, instance) =
                origin_of(slug, Path::new(path), agents).unwrap_or(("claude", 0));
            let _ = self.tag(slug, path, agent, instance, account);
        }
    }

    /// Exact session-qualified pane target (`=name:`): bare `=name` is rejected
    /// by tmux commands that expect a pane target.
    fn pane_target(slug: &str) -> String {
        format!("={slug}:")
    }

    /// Resolve and pin the session's active pane to an immutable tmux pane id (`%N`).
    fn pane_id(&self, slug: &str) -> Result<String, String> {
        let target = Self::pane_target(slug);
        let out = self.run(&["display-message", "-p", "-t", &target, "#{pane_id}"])?;
        let pane = out.trim();
        if !pane
            .strip_prefix('%')
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(format!("invalid tmux pane id for {slug}: {pane:?}"));
        }
        Ok(pane.to_string())
    }

    fn pane_lock(&self, pane: &str) -> Arc<Mutex<()>> {
        let mut locks = self.pane_locks.lock().unwrap_or_else(|e| e.into_inner());
        locks.entry(pane.to_string()).or_default().clone()
    }

    /// The last `lines` lines of the session's visible pane and scrollback
    /// (wrapped lines joined), for the phone's read-only view.
    pub fn capture(&self, slug: &str, lines: u32) -> Result<String, String> {
        let from = format!("-{lines}");
        let pane = self.pane_id(slug)?;
        self.run(&["capture-pane", "-p", "-J", "-t", &pane, "-S", &from])
    }

    /// Full history plus the visible pane, with colours and cursor, so a tile
    /// that was in the background can rebuild xterm without losing lines.
    pub fn capture_restore(&self, slug: &str) -> Result<PaneRestore, String> {
        let pane = self.pane_id(slug)?;
        let meta = self.run(&[
            "display-message",
            "-p",
            "-t",
            &pane,
            "#{cursor_x}\t#{cursor_y}\t#{pane_width}\t#{pane_height}\t#{alternate_on}\t#{history_size}",
        ])?;
        let mut parts = meta.trim().split('\t');
        let cursor_x = parts.next().unwrap_or("0").parse().unwrap_or(0);
        let cursor_y = parts.next().unwrap_or("0").parse().unwrap_or(0);
        let cols = parts.next().unwrap_or("80").parse().unwrap_or(80);
        let rows = parts.next().unwrap_or("24").parse().unwrap_or(24);
        let alternate = parts.next().unwrap_or("0") == "1";
        let history: u32 = parts.next().unwrap_or("0").parse().unwrap_or(0);
        let start = if history == 0 {
            "0".to_string()
        } else {
            format!("-{}", history.min(10_000))
        };
        // Without `-a`: that is the screen a full screen program will go back to, not the one it shows.
        let mut ansi = self.run(&["capture-pane", "-p", "-e", "-J", "-t", &pane, "-S", &start])?;
        // The end of the last line would scroll the screen up by one, away from the cursor.
        if ansi.ends_with('\n') {
            ansi.pop();
        }
        Ok(PaneRestore {
            ansi,
            cursor_x,
            cursor_y,
            cols,
            rows,
            alternate,
        })
    }

    /// Type `text` into the pinned pane literally, then Enter, serialized per pane.
    pub fn send_text(&self, slug: &str, text: &str) -> Result<(), String> {
        let pane = self.pane_id(slug)?;
        let lock = self.pane_lock(&pane);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        self.run(&["send-keys", "-t", &pane, "-l", "--", text])?;
        self.run(&["send-keys", "-t", &pane, "Enter"]).map(|_| ())
    }

    pub(crate) fn chat_pane(&self, slug: &str, home: &Path) -> Result<ChatPane, String> {
        let target = Self::pane_target(slug);
        let info = self.run(&["display-message", "-p", "-t", &target,
            "#{pane_id}\t#{pane_pid}\t#{@desk_agent}\t#{session_created}\t#{DESK_MIRROR_ID}\t#{CODEX_HOME}\t#{GEMINI_CLI_HOME}\t#{@desk_account}\t#{@desk_path}"])?;
        let invalid = || "mirror-unavailable".to_string();
        let fields: Vec<_> = info.trim_end_matches('\n').split('\t').collect();
        let [id, pid, agent, created, selector, codex, gemini, account, cwd] = fields.as_slice() else { return Err(invalid()) };
        if !id.strip_prefix('%').is_some_and(|s| s.parse::<u32>().is_ok()) {
            return Err(invalid());
        }
        // Gemini's own CLI gets a session id for a selector; with "title" it is Antigravity that runs in its place.
        let agent = if (*agent, *selector) == ("gemini", "title") { &"antigravity" } else { agent };
        let root = match *agent {
            "claude" | "" => PathBuf::new(),
            "codex" => if codex.is_empty() { home.join(".codex") } else { PathBuf::from(codex) }.join("sessions"),
            "gemini" => if gemini.is_empty() { home.to_owned() } else { PathBuf::from(gemini) }.join(".gemini/tmp"),
            "agy" | "antigravity" => home.join(".gemini/antigravity-cli/brain"),
            _ => return Err(invalid()),
        };
        Ok(ChatPane {
            id: id.to_string(),
            pid: pid.parse().map_err(|_| invalid())?,
            agent: if agent.is_empty() { "claude".into() } else { agent.to_string() },
            created: created.parse().map_err(|_| invalid())?,
            selector: selector.to_string(),
            cwd: PathBuf::from(cwd),
            root,
            account: account.to_string(),
        })
    }

    /// The visible pane only. Scrollback can contain a previous approval.
    pub(crate) fn chat_screen(&self, pane: &ChatPane) -> Result<(String, String), String> {
        let result = self.run(&["display-message", "-p", "-t", &pane.id, "#{pane_pid}\t#{pane_title}",
            ";", "capture-pane", "-p", "-J", "-t", &pane.id])?;
        let (header, screen) = result.split_once('\n').ok_or("missing pane")?;
        let (pid, title) = header.split_once('\t').ok_or("missing pane")?;
        if pid != pane.pid.to_string() {
            return Err("expired: pane changed".into());
        }
        Ok((title.to_owned(), screen.to_owned()))
    }

    /// Whether the agent still runs in the pane, for looking only: one list of processes serves every pane that is
    /// looked at now. "No" is asked again, for an agent that has just started. Before typing see `ensure_chat_agent`.
    fn runs_in(&self, pane: &ChatPane, command: &str) -> bool {
        if is_shell(command)
            && let Ok(text) = self.recent.get("ps", processes)
            && pane.accepts(&agent_under(pane.pid, command, &text))
        {
            return true;
        }
        pane.accepts(&foreground_name(pane.pid, command))
    }

    /// The pinned pane as it is now, in one tmux call.
    pub(crate) fn chat_look(&self, pane: &ChatPane) -> Result<ChatLook, String> {
        let result = self.run(&["display-message", "-p", "-t", &pane.id,
            "#{pane_pid}\t#{cursor_y}\t#{cursor_x}\t#{pane_current_command}\t#{pane_title}",
            ";", "capture-pane", "-p", "-t", &pane.id])?;
        let (header, screen) = result.split_once('\n').ok_or("missing pane")?;
        let fields: Vec<_> = header.splitn(5, '\t').collect();
        let [pid, row, col, command, title] = fields.as_slice() else { return Err("missing pane".into()) };
        if *pid != pane.pid.to_string() {
            return Err("expired: pane changed".into());
        }
        Ok(ChatLook {
            title: title.to_string(),
            screen: screen.into(),
            row: row.parse().map_err(|_| "Invalid terminal cursor")?,
            col: col.parse().map_err(|_| "Invalid terminal cursor")?,
            runs: self.runs_in(pane, command),
        })
    }

    fn ensure_chat_agent(&self, target: &ChatPane) -> Result<(), String> {
        let current = self.run(&["display-message", "-p", "-t", &target.id, "#{pane_pid}\t#{pane_current_command}"])?;
        if !current.trim().split_once('\t').is_some_and(|(pid, command)|
            pid == target.pid.to_string() && target.accepts(&foreground_name(target.pid, command))) {
            return Err(tr!(
                "Nie można potwierdzić, że agent nadal działa w tym kafelku. Przejdź do Terminala.",
                "Cannot confirm the agent is still running in this tile. Switch to Terminal."
            ).into());
        }
        Ok(())
    }

    /// Submit a local Claude command only at the empty prompt in the pinned pane.
    pub(crate) fn submit_chat_command(
        &self,
        target: &ChatPane,
        command: &str,
        check_idle: impl Fn() -> Result<(), String>,
        confirmed: impl Fn(&str) -> bool,
    ) -> Result<(), String> {
        let pane = target.id.as_str();
        let capture = || self.run(&["capture-pane", "-p", "-J", "-t", pane, "-S", "-40"]);
        let input = || -> Result<String, String> {
            let row = self.run(&["display-message", "-p", "-t", pane, "#{cursor_y}"])?;
            let row = row.trim().parse::<u16>().map_err(|_| "Invalid terminal cursor")?.to_string();
            let line = self.run(&["capture-pane", "-p", "-J", "-t", pane, "-S", &row, "-E", &row])?;
            Ok(line.trim_start().strip_prefix('❯').ok_or("Claude prompt is unavailable")?.trim().to_string())
        };
        let count_confirmations = |screen: &str| screen.lines().filter(|line| confirmed(line)).count();
        let previous_results = std::cell::Cell::new(0);
        self.paste_text_guarded(pane, command, |pasted| {
            self.ensure_chat_agent(target)?;
            check_idle()?;
            if !pasted {
                previous_results.set(count_confirmations(&capture()?));
                if !input()?.is_empty() {
                    return Err("Terminal musi pokazywać pusty wiersz poleceń agenta.".into());
                }
                return Ok(());
            }
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            loop {
                self.ensure_chat_agent(target)?;
                check_idle()?;
                if input().is_ok_and(|text| text == command) {
                    return Ok(());
                }
                if std::time::Instant::now() >= deadline {
                    return Err("Terminal nie potwierdził wpisania polecenia MCP.".into());
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }, || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            while std::time::Instant::now() < deadline {
                self.ensure_chat_agent(target)?;
                if count_confirmations(&capture()?) > previous_results.get() {
                    return Ok(());
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err("Terminal nie potwierdził zmiany MCP. Sprawdź stan w /mcp.".into())
        })
    }

    /// Paste `text` into the pinned pane as one bracketed paste (newlines stay
    /// inside the message), then Enter, serialized per pane.
    pub(crate) fn paste_text(&self, target: &ChatPane, text: &str) -> Result<(), String> {
        self.paste_text_checked(target, text, || Ok(()))
    }

    /// Check local-command availability under the same pane lock as paste/Enter.
    pub(crate) fn paste_text_checked(&self, target: &ChatPane, text: &str, verify: impl Fn() -> Result<(), String>) -> Result<(), String> {
        self.paste_text_guarded(&target.id, text, |_| {
            self.ensure_chat_agent(target)?;
            verify()
        }, || Ok(()))
    }

    pub(crate) fn call_pane(&self, slug: &str) -> Result<CallPane, String> {
        let target = Self::pane_target(slug);
        let identity = self.run(&["display-message", "-p", "-t", &target, CALL_PANE_IDENTITY])?;
        let identity = identity.trim();
        let id = identity.split('/').nth(2).unwrap_or_default();
        if !id.strip_prefix('%').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) {
            return Err("Połączenie nie ma działającego panelu terminala.".into());
        }
        Ok(CallPane { id: id.into(), identity: identity.into() })
    }

    pub(crate) fn call_frame(&self, pane: &CallPane, history: u32) -> Result<CallFrame, String> {
        let start = format!("-{history}");
        let captured = self.run(&[
            "display-message", "-p", "-t", &pane.id, CALL_PANE_FRAME, ";",
            "capture-pane", "-p", "-t", &pane.id, "-S", &start,
        ])?;
        let changed = || "Panel połączenia zakończył się lub zmienił.".to_string();
        let (header, text) = captured.split_once('\n').ok_or_else(changed)?;
        let mut fields = header.split('\t');
        if fields.next() != Some(&pane.identity) || fields.next() != Some("0") {
            return Err(changed());
        }
        let command = fields.next().filter(|s| !s.is_empty()).ok_or_else(changed)?;
        let pane_pid = pane.identity.rsplit('/').next().and_then(|p| p.parse().ok()).ok_or_else(changed)?;
        let command = foreground_name(pane_pid, command);
        let height: usize = fields.next().and_then(|s| s.parse().ok()).ok_or_else(changed)?;
        let visible_start = text.lines().count().checked_sub(height).ok_or_else(changed)?;
        let cursor_y = fields.next().and_then(|s| s.parse::<usize>().ok()).ok_or_else(changed)?;
        let cursor = (fields.next() == Some("1") && cursor_y < height).then(|| visible_start + cursor_y);
        let cursor_column = fields.next().and_then(|s| s.parse().ok()).ok_or_else(changed)?;
        Ok(CallFrame { text: text.into(), visible_start, cursor, cursor_column, command })
    }

    /// The verifier runs before paste and again after the application has
    /// painted the draft. The last check must pass before Enter can be sent.
    pub(crate) fn paste_call_text(
        &self,
        pane: &CallPane,
        text: &str,
        history: u32,
        verify: impl Fn(CallFrame, bool) -> Result<(), String>,
    ) -> Result<(), String> {
        self.paste_text_guarded(&pane.id, text, |pasted| verify(self.call_frame(pane, history)?, pasted), || Ok(()))
    }

    pub(crate) fn call_keys(&self, pane: &CallPane, keys: &[&str]) -> Result<(), String> {
        let lock = self.pane_lock(&pane.id);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        self.call_frame(pane, 0)?;
        self.run(&[&["send-keys", "-t", &pane.id], keys].concat()).map(drop)
    }

    /// Types a command of the agent itself. `verify` sees the pane before, and again before Enter; when it refuses
    /// then, the command is taken back and what was there stays.
    pub(crate) fn type_call_command(
        &self,
        pane: &CallPane,
        command: &str,
        verify: impl Fn(CallFrame, bool) -> Result<(), String>,
    ) -> Result<(), String> {
        let lock = self.pane_lock(&pane.id);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        verify(self.call_frame(pane, 0)?, false)?;
        self.run(&["send-keys", "-t", &pane.id, "-l", command])?;
        // The agent draws what was typed, and its list of commands.
        std::thread::sleep(std::time::Duration::from_millis(350));
        if let Err(error) = self.call_frame(pane, 0).and_then(|frame| verify(frame, true)) {
            let count = command.chars().count().to_string();
            let _ = self.run(&["send-keys", "-t", &pane.id, "-N", &count, "BSpace"]);
            return Err(error);
        }
        self.run(&["send-keys", "-t", &pane.id, "Enter"]).map(drop)
    }

    fn paste_text_guarded(
        &self,
        pane: &str,
        text: &str,
        check: impl Fn(bool) -> Result<(), String>,
        submitted: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        use std::io::Write;
        let lock = self.pane_lock(pane);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        check(false)?;
        let buffer = format!("desk-chat-{}", pane.trim_start_matches('%'));
        let mut child = self
            .command()
            .args(["load-buffer", "-b", &buffer, "-"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("tmux: {e}"))?;
        child
            .stdin
            .take()
            .ok_or("tmux: no stdin")?
            .write_all(text.as_bytes())
            .map_err(|e| format!("tmux: {e}"))?;
        let out = child.wait_with_output().map_err(|e| format!("tmux: {e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        if let Err(error) = check(false) {
            let _ = self.run(&["delete-buffer", "-b", &buffer]);
            return Err(error);
        }
        self.run(&["paste-buffer", "-p", "-d", "-b", &buffer, "-t", pane])?;
        // Let the agent take the paste before Enter submits it.
        std::thread::sleep(std::time::Duration::from_millis(150));
        check(true)?;
        self.run(&["send-keys", "-t", pane, "Enter"])?;
        submitted()
    }

    /// Capture and answer the same immutable pane, serially with chat input.
    pub(crate) fn answer_chat_permission(
        &self,
        target: &ChatPane,
        key: &str,
        verify: impl FnOnce(&str, &str) -> Result<(), String>,
    ) -> Result<(), String> {
        let pane = target.id.as_str();
        let lock = self.pane_lock(pane);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        self.ensure_chat_agent(target)?;
        let (title, screen) = self.chat_screen(target)?;
        verify(&title, &screen)?;
        self.ensure_chat_agent(target)?;
        self.run(&["send-keys", "-t", pane, key]).map(|_| ())
    }

    pub(crate) fn interrupt_chat(&self, target: &ChatPane) -> Result<(), String> {
        let lock = self.pane_lock(&target.id);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        self.ensure_chat_agent(target)?;
        self.run(&["send-keys", "-t", &target.id, "Escape"]).map(|_| ())
    }

    /// One named tmux key (`Enter`, `Escape`, ...) sent to the pinned pane.
    pub fn send_key(&self, slug: &str, key: &str) -> Result<(), String> {
        let pane = self.pane_id(slug)?;
        let lock = self.pane_lock(&pane);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        self.run(&["send-keys", "-t", &pane, key]).map(|_| ())
    }

    /// Pid of the process the session's pane started (its shell).
    pub fn pane_pid(&self, slug: &str) -> Option<u32> {
        let pane = self.pane_id(slug).ok()?;
        self.run(&["display-message", "-p", "-t", &pane, "#{pane_pid}"]).ok()?.trim().parse().ok()
    }

    /// Ends what runs in the session and keeps the session itself, with its screen, under
    /// the same name: its folder went away with a disk. [`Self::wake`] starts it again.
    #[cfg(unix)]
    pub(crate) fn sleep(&self, slug: &str, note: &str) -> Result<(), String> {
        let target = Self::pane_target(slug);
        let pid = self.pane_pid(slug).filter(|pid| *pid > 1).ok_or("the session has no process")?;
        let run_token = crate::shells::here().session_run(slug);
        let plan = crate::shells::here().prepare_cleanup(slug, Some(pid), run_token.as_deref(), true, &[]);
        self.run(&["set-option", "-p", "-t", &target, "remain-on-exit", "on"])?;
        // Older tmux has only its own words for this.
        let _ = self.run(&["set-option", "-p", "-t", &target, "remain-on-exit-format", &literal(note)]);
        self.run(&["set-option", "-t", &target, "@desk_asleep", "1"])?;
        let ps = crate::within::output(crate::background::command("ps").args(["-axo", "pid=,ppid="]), std::time::Duration::from_secs(10));
        let all = crate::restore::descendants(&String::from_utf8_lossy(&ps.map(|o| o.stdout).unwrap_or_default()), pid);
        let send = |all: &[u32], signal| all.iter().filter_map(|p| i32::try_from(*p).ok()).filter(|p| *p > 1).for_each(|p| {
            // SAFETY: plain signals to processes this very session started.
            unsafe { libc::kill(p, signal) };
        });
        // The shell at once: it would start another one in place of the agent.
        let below: Vec<u32> = all.iter().copied().filter(|p| *p != pid).collect();
        send(&below, libc::SIGTERM);
        send(&[pid], libc::SIGKILL);
        // SAFETY: signal zero only asks whether the process is there.
        let alive = |p: &u32| i32::try_from(*p).is_ok_and(|p| unsafe { libc::kill(p, 0) } == 0);
        for _ in 0..30 {
            if !below.iter().any(alive) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let left: Vec<u32> = below.into_iter().filter(alive).collect();
        send(&left, libc::SIGKILL);
        crate::shells::here().finish_cleanup(plan, slug, run_token.as_deref(), true, &[]);
        // tmux 3.4 on Linux can miss the end of the shell and then never writes the note. The end of any other child
        // makes it look again.
        let _ = self.run(&["run-shell", "true"]);
        Ok(())
    }

    #[cfg(not(unix))]
    pub(crate) fn sleep(&self, _: &str, _: &str) -> Result<(), String> {
        Err("only with tmux".into())
    }

    pub(crate) fn is_asleep(&self, slug: &str) -> bool {
        self.run(&["show-options", "-qv", "-t", &Self::pane_target(slug), "@desk_asleep"]).is_ok_and(|v| v.trim() == "1")
    }

    /// Starts a sleeping session in `cwd`: with `args` (see `respawn-pane`), or what ran in it before.
    pub(crate) fn wake(&self, slug: &str, cwd: &Path, args: &[&str]) -> Result<(), String> {
        let (target, cwd) = (Self::pane_target(slug), cwd.display().to_string());
        let start_in = literal(&cwd);
        let mut all = vec!["respawn-pane", "-k", "-t", &target, "-c", &start_in];
        all.extend(args);
        self.run(&all)?;
        for option in [["-p", "remain-on-exit"], ["-p", "remain-on-exit-format"], ["-q", "@desk_asleep"]] {
            let _ = self.run(&["set-option", "-u", option[0], "-t", &target, option[1]]);
        }
        let _ = self.run(&["set-option", "-t", &target, "@desk_path", &cwd]);
        Ok(())
    }

    /// The command that was started in the session.
    pub(crate) fn started_with(&self, slug: &str) -> String {
        self.run(&["display-message", "-p", "-t", &Self::pane_target(slug), "#{pane_start_command}"]).unwrap_or_default()
    }

    /// A client on another socket: tests never touch the real `desk` one.
    #[cfg(test)]
    pub fn with_socket(mut self, socket: &str) -> Self {
        self.socket = socket.to_string();
        self
    }

    /// kill-session detaches the PTY before its shell and command have
    /// necessarily finished handling SIGHUP. Wait for the pane process group.
    pub fn stop_for_chat(&self, slug: &str) -> Result<(), String> {
        #[cfg(unix)]
        let group = {
            let target = Self::pane_target(slug);
            let pid = self.run(&["display-message", "-p", "-t", &target, "#{pane_pid}"])?;
            pid.trim().parse::<i32>().ok().filter(|pid| *pid > 1).ok_or("Invalid pane PID")?
        };
        self.kill_session(slug)?;
        #[cfg(unix)]
        {
            let start = std::time::Instant::now();
            loop {
                // SAFETY: signal zero checks existence without sending a signal.
                if unsafe { libc::kill(-group, 0) } < 0
                    && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
                    break;
                }
                if start.elapsed().as_secs() >= 5 { return Err("Terminal did not exit".into()); }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        }
        Ok(())
    }

    pub fn kill_session(&self, slug: &str) -> Result<(), String> {
        #[cfg(unix)]
        let (run_token, plan) = {
            let pid = self.pane_pid(slug);
            let run_token = crate::shells::here().take_session_run(slug);
            let plan = crate::shells::here().prepare_cleanup(slug, pid, run_token.as_deref(), true, &[]);
            (run_token, plan)
        };
        let res = self.run(&["kill-session", "-t", &format!("={slug}")]).map(|_| ());
        #[cfg(unix)]
        crate::shells::here().finish_cleanup(plan, slug, run_token.as_deref(), true, &[]);
        res
    }
}

/// The tags of a session as one line of tmux commands. `target` is `=name:`, because `set-option -t` takes a pane
/// target: `=name` alone is not a session there.
fn tag_args<'a>(target: &'a str, path: &'a str, agent: &'a str, instance: &'a str, account: &'a str) -> Vec<&'a str> {
    let mut args = Vec::new();
    for (k, v) in [("@desk_path", path), ("@desk_agent", agent), ("@desk_instance", instance)] {
        args.extend(["set-option", "-t", target, k, v, ";"]);
    }
    if account.is_empty() {
        args.extend(["set-option", "-qu", "-t", target, "@desk_account"]);
    } else {
        args.extend(["set-option", "-t", target, "@desk_account", account]);
    }
    args
}

pub fn parse_sessions(out: &str) -> Vec<SessionInfo> {
    out.lines()
        .filter_map(|line| {
            let mut f = line.split('\t');
            let slug = f.next()?.to_string();
            let desk_path = f.next().unwrap_or_default();
            let session_path = f.next().unwrap_or_default();
            let agent = f.next().unwrap_or_default();
            let instance = f.next().unwrap_or_default().parse().unwrap_or(0);
            let account = f.next().unwrap_or_default();
            if slug.is_empty() {
                return None;
            }
            let path = if desk_path.is_empty() {
                session_path
            } else {
                desk_path
            };
            Some(SessionInfo {
                slug,
                path: path.to_string(),
                agent: if agent.is_empty() { "claude" } else { agent }.to_string(),
                instance,
                account: account.to_string(),
            })
        })
        .collect()
}

/// Which agent and sub-session a session name was made for, if any.
pub fn origin_of<'a>(slug: &str, path: &Path, agents: &'a [String]) -> Option<(&'a str, u32)> {
    agents.iter().find_map(|a| {
        (0..=64)
            .find(|&n| session_slug(path, a, n) == slug)
            .map(|n| (a.as_str(), n))
    })
}

/// Stable tmux-safe session name: sanitized folder name + 8 hex chars of a
/// hash of the full path (two `app` folders in different places do not clash;
/// `open_session` still checks the path, so a hash collision cannot mix them up).
pub fn slug(path: &Path) -> String {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let clean = sanitize(&name);
    let clean = if clean.is_empty() { "project" } else { &clean };
    format!(
        "{clean}-{:08x}",
        fnv1a(path.display().to_string().as_bytes()) as u32
    )
}

/// Session name for a project + agent + sub-session. The main Claude session
/// keeps the plain `slug(path)` so sessions from earlier versions still match.
pub fn session_slug(path: &Path, agent: &str, instance: u32) -> String {
    if agent == "claude" && instance == 0 {
        return slug(path);
    }
    let base = slug(path);
    let name = base.rsplit_once('-').map_or(base.as_str(), |(n, _)| n);
    let agent = sanitize(agent);
    let n = if instance > 0 {
        instance.to_string()
    } else {
        String::new()
    };
    let key = format!("{}\0{agent}\0{instance}", path.display());
    format!("{name}-{agent}{n}-{:08x}", fnv1a(key.as_bytes()) as u32)
}

/// Session name for a project + agent + sub-session + effective account.
/// Keeps `session_slug(path, agent, instance)` for unset or built-in
/// (`{agent}-default`) accounts so existing default-account sessions still match.
pub fn session_slug_for_account(
    path: &Path,
    agent: &str,
    instance: u32,
    account: Option<&str>,
) -> String {
    let Some(account) = account.filter(|a| !a.is_empty()) else {
        return session_slug(path, agent, instance);
    };
    let agent_clean = sanitize(agent);
    let builtin = format!("{agent_clean}-default");
    if account == builtin {
        return session_slug(path, agent, instance);
    }
    let base = slug(path);
    let name = base.rsplit_once('-').map_or(base.as_str(), |(n, _)| n);
    let acct_clean = sanitize(account);
    let prefix = format!("{agent_clean}-");
    let stripped = acct_clean
        .strip_prefix(&prefix)
        .filter(|s| !s.is_empty())
        .unwrap_or(if acct_clean.is_empty() {
            "account"
        } else {
            &acct_clean
        });
    let n = if instance > 0 {
        instance.to_string()
    } else {
        String::new()
    };
    let key = format!("{}\0{agent_clean}\0{instance}\0{account}", path.display());
    format!("{name}-{agent_clean}{n}-{stripped}-{:08x}", fnv1a(key.as_bytes()) as u32)
}

/// True when `info` matches the expected account-qualified session slug and metadata.
pub fn matches_session_identity(
    info: &SessionInfo,
    path: &str,
    agent: &str,
    instance: u32,
    expected_slug: &str,
) -> bool {
    info.slug == expected_slug
        && info.path == path
        && info.agent == agent
        && info.instance == instance
}

/// Classic sessions have older slugs. Reuse by exact identity, including account.
/// An empty tag denotes the builtin account only, never a chosen external account.
pub fn existing_session<'a>(
    sessions: &'a [SessionInfo],
    path: &str,
    agent: &str,
    instance: u32,
    expected_slug: &str,
    account: &str,
) -> Option<&'a SessionInfo> {
    let builtin = format!("{agent}-default");
    let default_account = account.is_empty() || account == builtin;
    let account_matches = |s: &SessionInfo| {
        s.account == account || (default_account && s.account.is_empty())
    };
    sessions
        .iter()
        .find(|s| matches_session_identity(s, path, agent, instance, expected_slug) && account_matches(s))
        .or_else(|| {
            // Classic Desk used a different slug even for external accounts.
            // Reuse only the exact path/agent/instance/account identity.
            sessions.iter().find(|s| {
                s.path == path && s.agent == agent && s.instance == instance && account_matches(s)
            })
        })
}

fn sanitize(s: &str) -> String {
    let mut clean = String::new();
    for c in s.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            clean.push(c);
        } else if !clean.ends_with('-') {
            clean.push('-');
        }
    }
    clean.trim_matches('-').to_string()
}

fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(0x100000001b3)
    })
}

/// tmux expands formats also in the folder of a new pane, and `#(…)` there runs a command:
/// a folder or a disk may be called anything.
fn literal(s: &str) -> String {
    s.replace('#', "##")
}

pub fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// The foreground command tmux reports for a running Claude Code. The native
/// CLI names its process after its version (for example `2.1.353`), older
/// installs show `claude`. A shell or any other program is not Claude.
pub(crate) fn is_claude_process_name(name: &str) -> bool {
    if name == "claude" {
        return true;
    }
    let parts: Vec<&str> = name.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

const CALL_PANE_IDENTITY: &str = "#{pid}/#{session_id}/#{pane_id}/#{pane_pid}";
const CALL_PANE_FRAME: &str = concat!(
    "#{pid}/#{session_id}/#{pane_id}/#{pane_pid}\t#{pane_in_mode}\t#{pane_current_command}",
    "\t#{pane_height}\t#{cursor_y}\t#{cursor_flag}\t#{cursor_x}",
);

#[cfg(test)]
mod tests {
    #[test]
    fn many_questions_at_once_are_one_and_a_change_asks_again() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (recent, asked) = (super::Recent::default(), AtomicUsize::new(0));
        let ask = || recent.get("list", || {
            std::thread::sleep(std::time::Duration::from_millis(30));
            Ok(asked.fetch_add(1, Ordering::SeqCst).to_string())
        }).unwrap();
        std::thread::scope(|s| for _ in 0..12 { s.spawn(|| assert_eq!(ask(), "0")); });
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        recent.forget();
        assert_eq!(ask(), "1");
        // Another question has an answer of its own, and a failure is not kept.
        assert!(recent.get("panes", || Err("no server".into())).is_err());
        assert_eq!(recent.get("panes", || Ok("now".into())).unwrap(), "now");
    }

    #[test]
    fn only_a_missing_server_counts_as_no_sessions() {
        assert!(super::no_server("no server running on /tmp/tmux-501/desk"));
        assert!(super::no_server("error connecting to /private/tmp/tmux-501/desk (No such file or directory)"));
        for real in ["error connecting to /tmp/tmux-501/desk (Permission denied)", "server exited unexpectedly", "tmux: timed out", ""] {
            assert!(!super::no_server(real), "{real}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn without_a_server_the_answer_is_kept_and_a_new_session_shows_at_once() {
        if !crate::background::command("tmux").arg("-V").output().is_ok_and(|o| o.status.success()) {
            eprintln!("skipped: no tmux");
            return;
        }
        let dir = std::env::temp_dir().join(format!("desk-tmux-none-{}", std::process::id()));
        let tmux = super::Tmux::private_for_chat_test(&dir);
        assert!(tmux.list_sessions().is_empty());
        assert!(tmux.recent.0.lock().unwrap().values().any(|(_, text)| text.is_empty()), "asked again each time");
        tmux.run(&["new-session", "-d", "-s", "first", "/bin/sleep", "60"]).unwrap();
        let seen = tmux.list_sessions().len();
        let _ = tmux.run(&["kill-server"]);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(seen, 1);
    }

    #[test]
    fn only_what_leaves_the_list_as_it_was_keeps_the_answers() {
        for reads in ["list-sessions", "display-message", "capture-pane", "send-keys"] {
            assert!(super::keeps_sessions(&[reads, "-t", "x"]), "{reads}");
        }
        for changes in ["new-session", "kill-session", "set-option", "respawn-pane", "kill-server", "rename-session"] {
            assert!(!super::keeps_sessions(&[changes]), "{changes}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn an_agent_in_the_launch_shells_group_is_the_foreground_program() {
        use std::os::unix::process::CommandExt;
        // Like a tile: the shell runs the agent in its own process group, without job control.
        let mut shell = crate::background::command("/bin/sh")
            .args(["-c", "sleep 5; exit 0"])
            .process_group(0)
            .spawn()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert_eq!(super::foreground_name(shell.id(), "sh"), "sleep");
        // Another program name is never replaced.
        assert_eq!(super::foreground_name(shell.id(), "vim"), "vim");
        let _ = shell.kill();
        let _ = shell.wait();
    }

    #[test]
    fn claude_process_names_include_the_native_version_title() {
        assert!(super::is_claude_process_name("claude"));
        assert!(super::is_claude_process_name("2.1.353"));
        for other in ["zsh", "-zsh", "bash", "sh", "fish", "node", "vim", "2.1", "2.1.x", "1..2", ""] {
            assert!(!super::is_claude_process_name(other), "{other}");
        }
    }

    #[cfg(unix)]
    fn chat_fixture() -> (tempfile::TempDir, Tmux) {
        use std::{fs, os::unix::fs::PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("tmux-fixture");
        fs::write(&bin, r#"#!/bin/sh
cd "$(dirname "$0")" || exit 1
case "$*" in
  *'#{pid}/'*'#{cursor_y}'*)
    printf '11/$3/%%42/%s\t0\t%s\t1\t0\t1\t0\n' "$(cat pane-pid)" "$(cat foreground)"
    cat screen
    printf '%s\n' "$*" >> log
    exit;;
  *'#{pid}/'*) printf '11/$3/%%42/%s\n' "$(cat pane-pid)"; exit;;
  *'#{pane_id}'*) echo '%42'; exit;;
  *'#{pane_current_command}'*) printf '101\t'; cat foreground; exit;;
  *'#{cursor_y}'*) echo 9; exit;;
esac
printf '%s\n' "$*" >> log
case "$*" in
  *'capture-pane'*'-E 9'*) cat input;;
  *'capture-pane'*'-S -40'*) if test -f confirmation; then cat confirmation; fi;;
  *'capture-pane'*) printf '101\tunit\n';;
  *'load-buffer'*) cat >paste;;
  *'paste-buffer'*)
    if test -f exit-on-paste; then echo zsh > foreground; fi
    if test -f input; then printf '❯ %s\n' "$(cat paste)" > input; fi;;
  *'send-keys'*' Enter'*) printf 'Turned off MCP server "docs"\n' > confirmation;;
esac
"#).unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(dir.path().join("pane-pid"), "21").unwrap();
        fs::write(dir.path().join("screen"), "\n").unwrap();
        let tmux = Tmux::new(dir.path(), bin).unwrap();
        (dir, tmux)
    }

    #[cfg(unix)]
    fn chat_target(agent: &str) -> ChatPane {
        ChatPane { id: "%42".into(), pid: 101, agent: agent.into(), ..Default::default() }
    }

    #[cfg(unix)]
    #[test]
    fn configuration_paste_refuses_before_input_and_submits_once_when_idle() {
        let (dir, tmux) = chat_fixture();
        std::fs::write(dir.path().join("foreground"), "claude\n").unwrap();
        assert!(tmux.paste_text_checked(&chat_target("claude"), "/model sonnet", || Err("mirror_busy".into())).is_err());
        assert!(!dir.path().join("log").exists(), "busy means no buffer, paste or Enter");
        tmux.paste_text_checked(&chat_target("claude"), "/effort max", || Ok(())).unwrap();
        let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
        assert_eq!(log.lines().filter(|l| l.contains("paste-buffer")).count(), 1);
        assert_eq!(log.lines().filter(|l| l.contains("send-keys") && l.ends_with("Enter")).count(), 1);
        assert!(log.lines().all(|l| !l.contains("paste-buffer") || l.ends_with("-t %42")));
    }

    #[cfg(unix)]
    #[test]
    fn chat_paste_refuses_a_finished_agent_before_any_terminal_input() {
        let (dir, tmux) = chat_fixture();
        std::fs::write(dir.path().join("foreground"), "zsh\n").unwrap();
        assert!(tmux.paste_text(&chat_target("claude"), "hello from chat").is_err());
        assert!(!dir.path().join("log").exists());
    }

    #[cfg(unix)]
    #[test]
    fn chat_paste_rechecks_the_foreground_before_submitting() {
        let (dir, tmux) = chat_fixture();
        std::fs::write(dir.path().join("foreground"), "claude\n").unwrap();
        std::fs::write(dir.path().join("exit-on-paste"), "").unwrap();
        assert!(tmux.paste_text(&chat_target("claude"), "hello from chat").is_err());
        let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
        assert!(log.contains("paste-buffer"));
        assert!(!log.contains("send-keys"), "an exited CLI must not submit to its shell");
    }

    #[cfg(unix)]
    #[test]
    fn chat_permission_never_sends_a_key_when_verification_fails() {
        let (dir, tmux) = chat_fixture();
        std::fs::write(dir.path().join("foreground"), "claude\n").unwrap();
        let result = tmux.answer_chat_permission(&chat_target("claude"), "Enter", |_, _| Err("expired".into()));
        assert_eq!(result, Err("expired".into()));
        let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
        assert!(log.contains("capture-pane"));
        assert!(!log.contains("send-keys"));
    }

    #[cfg(unix)]
    #[test]
    fn chat_paste_submits_to_codex_with_the_attachment_path() {
        let (dir, tmux) = chat_fixture();
        std::fs::write(dir.path().join("foreground"), "codex\n").unwrap();
        let message = crate::mirror::compose("check", &["/p/my file".into()]);
        tmux.paste_text(&chat_target("codex"), &message).unwrap();
        assert_eq!(std::fs::read_to_string(dir.path().join("paste")).unwrap(), "check \"/p/my file\"");
    }

    #[cfg(unix)]
    #[test]
    fn checked_voice_paste_never_submits_if_approval_appears_during_paste() {
        let (dir, tmux) = chat_fixture();
        std::fs::write(dir.path().join("foreground"), "claude\n").unwrap();
        let checks = std::cell::Cell::new(0);
        let pane = tmux.call_pane("unit").unwrap();
        let result = tmux.paste_call_text(&pane, "continue our conversation", 0, |_, _| {
            checks.set(checks.get() + 1);
            if checks.get() >= 3 { Err("approval required".into()) } else { Ok(()) }
        });
        assert_eq!(result, Err("approval required".into()));
        let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
        assert!(log.contains("paste-buffer"));
        assert!(!log.contains("send-keys"), "voice must never press Enter on an approval");
    }

    #[cfg(unix)]
    #[test]
    fn checked_voice_paste_refuses_before_input_and_checks_the_pinned_pane() {
        let (dir, tmux) = chat_fixture();
        std::fs::write(dir.path().join("foreground"), "claude\n").unwrap();
        let pane = tmux.call_pane("unit").unwrap();
        let result = tmux.paste_call_text(&pane, "hello", 0, |_, _| Err("session changed".into()));
        assert_eq!(result, Err("session changed".into()));
        let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
        assert!(log.contains("capture-pane -p -t %42"));
        assert!(!log.contains("load-buffer"));
        assert!(!log.contains("paste-buffer"));
        assert!(!log.contains("send-keys"));
    }

    #[cfg(unix)]
    #[test]
    fn call_paste_refuses_a_replaced_pane_even_if_the_slug_and_agent_are_the_same() {
        let (dir, tmux) = chat_fixture();
        std::fs::write(dir.path().join("foreground"), "codex\n").unwrap();
        let pane = tmux.call_pane("unit").unwrap();
        std::fs::write(dir.path().join("pane-pid"), "22").unwrap();
        assert!(tmux.paste_call_text(&pane, "hello", 0, |_, _| Ok(())).is_err());
        let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
        assert!(!log.contains("load-buffer"));
        assert!(!log.contains("send-keys"));
    }

    #[cfg(unix)]
    #[test]
    fn call_reply_stays_in_the_originating_pane_after_switching_windows() {
        if crate::background::command("tmux").arg("-V").output().is_err() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let socket = format!("desk-call-test-{}", std::process::id());
        let tmux = Tmux { socket, ..Tmux::new(dir.path(), "tmux".into()).unwrap() };
        struct OwnedServer<'a>(&'a Tmux);
        impl Drop for OwnedServer<'_> {
            fn drop(&mut self) {
                let _ = self.0.run(&["kill-server"]);
            }
        }
        let _server = OwnedServer(&tmux);
        tmux.run(&["new-session", "-d", "-s", "caller", "/bin/sh", "-c",
            "read -r reply; printf 'Call reply: %s\\n' \"$reply\"; sleep 10"]).unwrap();
        let pane = tmux.call_pane("caller").unwrap();
        tmux.run(&["new-window", "-t", "=caller:", "/bin/sleep", "10"]).unwrap();
        let other = tmux.call_pane("caller").unwrap();
        assert_ne!(pane, other);

        tmux.paste_call_text(&pane, "same session", 0, |_, _| Ok(())).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while !tmux.call_frame(&pane, 0).unwrap().text.contains("Call reply: same session") {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(!tmux.call_frame(&other, 0).unwrap().text.contains("same session"));
    }

    #[cfg(unix)]
    #[test]
    fn a_command_is_not_sent_together_with_words_left_in_the_composer() {
        if crate::background::command("tmux").arg("-V").output().is_err() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let socket = format!("desk-command-test-{}", std::process::id());
        let tmux = Tmux { socket, ..Tmux::new(dir.path(), "tmux".into()).unwrap() };
        struct OwnedServer<'a>(&'a Tmux);
        impl Drop for OwnedServer<'_> {
            fn drop(&mut self) {
                let _ = self.0.run(&["kill-server"]);
            }
        }
        let _server = OwnedServer(&tmux);
        tmux.run(&["new-session", "-d", "-s", "caller", "/bin/sh", "-c",
            "while :; do printf '❯ '; read -r line; printf 'sent: %s\\n' \"$line\"; done"]).unwrap();
        let pane = tmux.call_pane("caller").unwrap();
        let screen = || tmux.call_frame(&pane, 0).unwrap().text;
        let shows = |what: &dyn Fn(&str) -> bool| {
            for _ in 0..200 {
                if what(&screen()) { return; }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            panic!("{}", screen());
        };
        let command = || tmux.type_call_command(&pane, "/voice call", |frame, typed| {
            let ok = !typed || crate::claude_call::composer(&frame.text) == Some("/voice call");
            ok.then_some(()).ok_or("words".into())
        });
        shows(&|text| text.contains('❯'));
        tmux.run(&["send-keys", "-t", &pane.id, "-l", "my words"]).unwrap();
        shows(&|text| text.contains("my words"));
        assert!(command().is_err());
        // Time for a wrong Enter to show.
        std::thread::sleep(std::time::Duration::from_millis(300));
        let after = screen();
        assert!(!after.contains("sent:"), "{after}");
        assert_eq!(crate::claude_call::composer(&after), Some("my words"));

        tmux.run(&["send-keys", "-t", &pane.id, "Enter"]).unwrap();
        shows(&|text| text.contains("sent: my words") && crate::claude_call::composer(text) == Some(""));
        command().unwrap();
        shows(&|text| text.contains("sent: /voice call"));
    }

    #[cfg(unix)]
    #[test]
    fn chat_paste_submits_once_to_a_confirmed_claude_process() {
        let (dir, tmux) = chat_fixture();
        std::fs::write(dir.path().join("foreground"), "claude\n").unwrap();
        tmux.paste_text(&chat_target("claude"), "hello from chat").unwrap();
        let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
        assert_eq!(log.lines().filter(|line| line.contains("send-keys") && line.ends_with("Enter")).count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn chat_mcp_command_checks_the_prompt_and_waits_for_confirmation() {
        let (dir, tmux) = chat_fixture();
        std::fs::write(dir.path().join("foreground"), "claude\n").unwrap();
        std::fs::write(dir.path().join("input"), "❯ unfinished draft\n").unwrap();
        let submit = || tmux.submit_chat_command(&chat_target("claude"), "/mcp disable docs", || Ok(()),
            |line| line == "Turned off MCP server \"docs\"");
        assert!(submit().is_err());
        assert!(!std::fs::read_to_string(dir.path().join("log")).unwrap().contains("send-keys"));
        std::fs::write(dir.path().join("input"), "❯ \n").unwrap();
        submit().unwrap();
        let log = std::fs::read_to_string(dir.path().join("log")).unwrap();
        assert_eq!(log.lines().filter(|line| line.contains("send-keys") && line.ends_with("Enter")).count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn review_same_pane_requests_keep_their_own_enter() {
        use std::{fs, os::unix::fs::PermissionsExt, time::Duration};
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("tmux");
        fs::write(
            &bin,
            r#"#!/bin/sh
    cd "$(dirname "$0")" || exit 1
    shift 5
    if [ "$1" = display-message ]; then echo '%42'; exit; fi
    printf '%s\n' "$*" >> log
    for last; do :; done
    if [ "$last" = first ]; then
      touch ready
      sleep 0.3
    fi
    "#,
        )
        .unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
        let t = Tmux::new(dir.path(), bin).unwrap();
        let first = t.clone();
        let a = std::thread::spawn(move || first.send_text("unit", "first"));
        // The first start of a new script can take seconds on a busy Mac.
        for _ in 0..1000 {
            if dir.path().join("ready").exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(dir.path().join("ready").exists());
        t.send_text("unit", "second").unwrap();
        a.join().unwrap().unwrap();
        let log = fs::read_to_string(dir.path().join("log")).unwrap();
        assert_eq!(
            log.lines()
                .map(|l| l.split_whitespace().last().unwrap())
                .collect::<Vec<_>>(),
            ["first", "Enter", "second", "Enter"]
        );
        assert!(log.lines().all(|l| l.contains("-t %42 ")), "{log}");
    }

    #[cfg(unix)]
    #[test]
    fn invalid_pane_id_is_rejected_before_sending_keys() {
        use std::{fs, os::unix::fs::PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("tmux");
        fs::write(
            &bin,
            r#"#!/bin/sh
    cd "$(dirname "$0")" || exit 1
    shift 5
    if [ "$1" = display-message ]; then echo 'not-a-pane'; exit; fi
    printf '%s\n' "$*" >> log
    "#,
        )
        .unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
        let t = Tmux::new(dir.path(), bin).unwrap();
        assert!(t.send_text("unit", "hello").is_err());
        assert!(t.send_key("unit", "Enter").is_err());
        assert!(t.capture("unit", 20).is_err());
        assert!(!dir.path().join("log").exists());
    }

    use super::*;

    #[test]
    fn slug_is_tmux_safe_and_stable() {
        let s = slug(Path::new("/Users/k/Documents/projects/acme.crm v2"));
        assert!(s.starts_with("acme-crm-v2-"), "{s}");
        assert_eq!(s.len(), "acme-crm-v2-".len() + 8);
        assert!(s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
        assert_eq!(s, slug(Path::new("/Users/k/Documents/projects/acme.crm v2")));
    }

    #[test]
    fn pane_target_uses_exact_session_qualifier() {
        assert_eq!(Tmux::pane_target("app-1234"), "=app-1234:");
    }

    #[test]
    fn right_click_bindings_are_picked_from_list_keys() {
        let keys = "bind-key -T root MouseDown1Pane select-pane -t = \\; send-keys -M
bind-key -T root MouseDown3Pane            if-shell -F -t = \"#{mouse_any_flag}\" { display-menu x }
bind-key -T root M-MouseDown3Status        display-menu -T y
bind-key -T root WheelUpPane               send-keys -M
";
        assert_eq!(
            right_click_bindings(keys),
            "bind-key -T root MouseDown3Pane            if-shell -F -t = \"#{mouse_any_flag}\" { display-menu -O x }
bind-key -T root M-MouseDown3Status        display-menu -O -T y
"
        );
    }

    #[test]
    fn same_name_different_path_differs() {
        assert_ne!(slug(Path::new("/a/app")), slug(Path::new("/b/app")));
        // Collided with the old 16-bit suffix.
        assert_ne!(
            slug(Path::new("/projects/498/app")),
            slug(Path::new("/projects/784/app"))
        );
    }

    #[test]
    fn session_slugs_per_agent_and_instance() {
        let p = Path::new("/Users/k/acme-crm");
        assert_eq!(session_slug(p, "claude", 0), slug(p));
        let codex = session_slug(p, "codex", 0);
        let sub = session_slug(p, "claude", 1);
        assert!(codex.starts_with("acme-crm-codex-"), "{codex}");
        assert!(sub.starts_with("acme-crm-claude1-"), "{sub}");
        assert_ne!(codex, sub);
        assert_ne!(session_slug(p, "codex", 1), codex);
        assert!(codex.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    }

    #[test]
    fn session_identity_distinguishes_accounts_and_preserves_builtin_slug() {
        let p = Path::new("/Users/k/acme-crm");
        let path_s = p.display().to_string();
        assert_eq!(
            session_slug_for_account(p, "claude", 0, None),
            session_slug(p, "claude", 0)
        );
        assert_eq!(
            session_slug_for_account(p, "claude", 0, Some("claude-default")),
            session_slug(p, "claude", 0)
        );
        let slug_a = session_slug_for_account(p, "claude", 0, Some("claude-work"));
        let slug_b = session_slug_for_account(p, "claude", 0, Some("claude-personal"));
        assert_ne!(slug_a, slug_b);
        assert_ne!(slug_a, session_slug(p, "claude", 0));
        assert!(slug_a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
        assert!(slug_b.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));

        let session_a = SessionInfo {
            slug: slug_a.clone(),
            path: path_s.clone(),
            agent: "claude".into(),
            instance: 0,
            account: "claude-work".into(),
        };
        assert!(matches_session_identity(&session_a, &path_s, "claude", 0, &slug_a));
        assert!(!matches_session_identity(&session_a, &path_s, "claude", 0, &slug_b));
    }

    #[test]
    fn slug_of_weird_name() {
        assert!(slug(Path::new("/x/...")).starts_with("project-"));
    }

    #[test]
    fn parses_list_sessions() {
        let out = "acme-crm-1a2b\t/Users/k/acme-crm\t/Users/k/acme-crm\tcodex\t2\tcodex-work\n\
                   old-0000\t\t/Users/k/old\n\n";
        let s = parse_sessions(out);
        assert_eq!(s.len(), 2);
        assert_eq!(s[0].path, "/Users/k/acme-crm");
        assert_eq!(s[0].agent, "codex");
        assert_eq!(s[0].instance, 2);
        assert_eq!(s[0].account, "codex-work");
        assert_eq!(s[1].path, "/Users/k/old");
        assert_eq!(s[1].agent, "claude");
        assert_eq!(s[1].instance, 0);
        assert_eq!(s[1].account, "");
    }

    #[test]
    fn quotes_for_shell() {
        assert_eq!(shell_quote("/a b/c'd"), r"'/a b/c'\''d'");
    }

    #[test]
    fn recovers_agent_and_instance_from_the_name() {
        let p = Path::new("/Users/x/projects/shop");
        let agents = vec!["claude".to_string(), "codex".to_string()];
        let codex = session_slug(p, "codex", 0);
        let sub = session_slug(p, "claude", 2);
        assert_eq!(origin_of(&codex, p, &agents), Some(("codex", 0)));
        assert_eq!(origin_of(&sub, p, &agents), Some(("claude", 2)));
        assert_eq!(origin_of("shop-08c5", p, &agents), None);
    }

    #[test]
    fn bundled_tmux_is_copied_once_and_replaced_when_it_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let bundled = tmp.path().join("tmux");
        std::fs::write(&bundled, "v1").unwrap();
        let support = tmp.path().join("support");
        let copy = install_copy(&bundled, &support).unwrap();
        assert_eq!(copy, crate::env::runtime_dir(&support).join("bin/tmux"));
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "v1");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&copy).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o755);
        }
        let first = std::fs::metadata(&copy).unwrap().modified().unwrap();
        install_copy(&bundled, &support).unwrap();
        assert_eq!(std::fs::metadata(&copy).unwrap().modified().unwrap(), first);
        std::fs::write(&bundled, "v2").unwrap();
        install_copy(&bundled, &support).unwrap();
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), "v2");
        assert!(install_copy(&tmp.path().join("none"), &support).is_none());
    }

    /// Same stable startup policy, but never talk to the user's Desk socket.
    #[cfg(unix)]
    #[test]
    fn legacy_session_survives_startup_and_shutdown_on_private_socket() {
        use std::fs;
        if crate::background::command("tmux").arg("-V").output().is_err() {
            eprintln!("tmux not installed; skipped");
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let support = temp.path();
        let old_files = [
            ("tmux.conf", "set -g status on\n"),
            ("desk-hook.sh", "#!/bin/sh\n# classic hook\n"),
            ("desk-statusline.sh", "#!/bin/sh\n# classic status line\n"),
            ("claude-hooks.json", "{}\n"),
            ("layout.json", r#"{"titles":{"/sample":"Legacy tile"}}"#),
        ];
        for (name, value) in old_files {
            fs::write(support.join(name), value).unwrap();
        }
        let old_bin = support.join("bin/tmux");
        fs::create_dir(old_bin.parent().unwrap()).unwrap();
        fs::write(&old_bin, b"old bundle").unwrap();
        let fixture_bundle = support.join("fixture-tmux");
        fs::write(&fixture_bundle, b"new bundle").unwrap();
        assert_ne!(install_copy(&fixture_bundle, support).unwrap(), old_bin);
        assert_eq!(fs::read(old_bin).unwrap(), b"old bundle");

        let socket = format!("desk-parity-{}-{}", std::process::id(), support.file_name().unwrap().to_string_lossy());
        let client = Tmux { socket, ..Tmux::new(support, "tmux".into()).unwrap() };
        struct OwnedServer(Tmux);
        impl Drop for OwnedServer {
            fn drop(&mut self) {
                let _ = self.0.run(&["kill-server"]);
            }
        }
        let server = OwnedServer(client);
        let slug = "classic-agent-legacy-name";
        let target = format!("={slug}:");
        let project = support.to_str().unwrap();
        server.0.run(&["new-session", "-d", "-s", slug, "-c", project, "/bin/sleep", "60"]).unwrap();
        server.0.tag(slug, project, "claude", 0, "").unwrap();
        server.0.run(&["set-option", "-g", "status", "on"]).unwrap();
        let fingerprint = || server.0.run(&[
            "display-message", "-t", &target, "-p", "#{pid}/#{session_id}/#{pane_id}/#{pane_pid}",
        ]).unwrap();
        let before = fingerprint();

        let backend = crate::backend::Backend::Tmux {
            tmux: server.0.clone(),
            ptys: crate::pty::PtyManager::default(),
        };
        backend.prepare_startup(&["claude".into()], false, true);
        let layout = crate::layout::load_for_startup(support).unwrap();
        assert_eq!(layout.titles["/sample"], "Legacy tile");
        let hooks = crate::hooks::install(support).unwrap();
        assert_ne!(hooks.settings, support.join("claude-hooks.json"));
        assert_eq!(hooks.state_dir, support.join("state"));
        let live = backend.list();
        let expected = session_slug(support, "claude", 0);
        assert_ne!(expected, slug);
        assert_eq!(existing_session(&live, project, "claude", 0, &expected, "claude-default").unwrap().slug, slug);
        assert!(existing_session(&live, project, "claude", 0, &expected, "claude-work").is_none());
        assert_eq!(live.len(), 1);
        assert_eq!(fingerprint(), before);
        assert_eq!(server.0.run(&["show-options", "-gv", "status"]).unwrap().trim(), "on");
        let crate::backend::Backend::Tmux { tmux, ptys } = &backend else { unreachable!() };
        let (detached, exit) = std::sync::mpsc::channel();
        ptys.attach_client(tmux, slug, 80, 24, |_| true, move |_, id| {
            let _ = detached.send(id);
        }).unwrap();
        let started = std::time::Instant::now();
        while server.0.run(&["list-clients", "-F", "#{session_name}"]).unwrap().trim() != slug {
            assert!(started.elapsed().as_secs() < 3, "the PTY never attached to the existing session");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        backend.shutdown();
        assert_eq!(exit.recv_timeout(std::time::Duration::from_secs(3)).unwrap(), slug);
        assert_eq!(fingerprint(), before);
        assert_eq!(backend.list(), live);
        for (name, value) in old_files {
            assert_eq!(fs::read_to_string(support.join(name)).unwrap(), value, "{name}");
        }
    }

    /// The shell of a tile starts once, not twice, and a taken name does not end the session that has it.
    #[test]
    fn a_plain_shell_starts_directly_and_a_taken_name_stays() {
        if crate::background::command("tmux").arg("-V").output().is_err() {
            eprintln!("tmux not installed; skipped");
            return;
        }
        struct Server(Tmux);
        impl Drop for Server {
            fn drop(&mut self) {
                let _ = self.0.run(&["kill-server"]);
            }
        }
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().canonicalize().unwrap();
        let t = Server(Tmux::new(&dir, "tmux".into()).unwrap().with_socket(&format!("desk-shell-{}", std::process::id())));
        let script = crate::agents::launch_script("shell", "", Path::new("/none"));
        assert!(crate::agents::is_plain_shell(&script) && !crate::agents::is_plain_shell("claude; exec zsh -l"));
        let start = std::time::Instant::now();
        t.0.new_session("s", &dir, &script, &[("DESK_SLUG", "s".into())], "shell", 3, "").unwrap();
        eprintln!("a shell session is ready after {:?}", start.elapsed());
        assert!(t.0.started_with("s").trim_end().ends_with("-li"), "{}", t.0.started_with("s"));
        let want = vec![SessionInfo { slug: "s".into(), path: dir.display().to_string(), agent: "shell".into(), instance: 3, account: String::new() }];
        assert_eq!(t.0.list_sessions(), want);
        let error = t.0.new_session("s", &dir, &script, &[], "codex", 1, "x").unwrap_err();
        assert!(error.starts_with("duplicate session"), "{error}");
        assert_eq!(t.0.list_sessions(), want);
    }

    /// Real tmux on a throwaway socket: a new session must come back tagged
    /// (tmux 3.6 rejects `set-option -t =name`, which left every session untagged).
    #[test]
    fn a_session_sleeps_without_its_processes_and_wakes_in_another_folder() {
        if crate::background::command("tmux").arg("-V").output().is_err() {
            eprintln!("tmux not installed; skipped");
            return;
        }
        struct Server(Tmux);
        impl Drop for Server {
            fn drop(&mut self) {
                let _ = self.0.command().arg("kill-server").output();
            }
        }
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        // A disk may be called like a command of tmux.
        let (old, new) = (root.join("a#(touch ran)"), root.join("a#(touch ran) 1"));
        std::fs::create_dir(&old).unwrap();
        std::fs::create_dir(&new).unwrap();
        let t = Server(Tmux::new(&root, "tmux".into()).unwrap().with_socket(&format!("desk-sleep-{}", std::process::id())));
        let shown = |what: &str| {
            let started = std::time::Instant::now();
            // The pane wraps long paths.
            while !t.0.capture("s", 50).unwrap_or_default().replace('\n', "").contains(what) {
                assert!(started.elapsed().as_secs() < 10, "{what} never appeared in {:?}", t.0.capture("s", 50));
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        };
        t.0.new_session("s", &old, "echo in \"${PWD##*/}\"; sleep 61 & sleep 62", &[], "claude", 0, "").unwrap();
        shown("in a#(touch ran)");
        let pid = t.0.pane_pid("s").unwrap();
        let ps = || String::from_utf8(crate::background::command("ps").args(["-axo", "pid=,ppid="]).output().unwrap().stdout).unwrap();
        let before = crate::restore::descendants(&ps(), pid);
        assert!(before.len() > 1);
        t.0.sleep("s", "Paused: disk #1").unwrap();
        shown("Paused: disk #1");
        assert!(t.0.is_asleep("s") && t.0.has_session("s"));
        let now = ps();
        let runs = |pid: &u32| now.lines().any(|l| l.split_whitespace().next() == Some(&pid.to_string()));
        assert!(!before.iter().any(runs), "nothing of the session runs on");
        assert_eq!(t.0.list_sessions()[0].path, old.display().to_string());

        // The agent starts again in the same tile, under the new path of the disk.
        t.0.new_session("s", &new, "echo again \"${PWD##*/}\"; sleep 60", &[], "claude", 0, "").unwrap();
        shown("again a#(touch ran) 1");
        assert!(!t.0.is_asleep("s"));
        assert_eq!(t.0.list_sessions()[0].path, new.display().to_string());
        // What has no conversation to go on with runs as it was started.
        t.0.sleep("s", "Paused").unwrap();
        t.0.wake("s", &old, &[]).unwrap();
        shown("again a#(touch ran)");
        assert_eq!(t.0.list_sessions().len(), 1);
        assert!(!old.join("ran").exists() && !new.join("ran").exists() && !root.join("ran").exists());
    }

    #[test]
    fn new_sessions_are_tagged_and_untagged_ones_repaired() {
        if crate::background::command("tmux").arg("-V").output().is_err() {
            eprintln!("tmux not installed; skipped");
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let t = Tmux {
            socket: format!("desk-test-{}", std::process::id()),
            ..Tmux::new(tmp.path(), "tmux".into()).unwrap()
        };
        let dir = tmp.path().canonicalize().unwrap();
        let git = |args: &[&str]| {
            let result = crate::background::command("git").arg("-C").arg(&dir).args(args).output().unwrap();
            assert!(result.status.success());
            String::from_utf8(result.stdout).unwrap().trim().to_string()
        };
        git(&["init", "-q"]);
        git(&["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "Base", "--allow-empty"]);
        let start = git(&["rev-parse", "HEAD"]);
        let slug = session_slug(&dir, "codex", 1);
        t.new_session(&slug, &dir, "sleep 60", &[], "codex", 1, "codex-work")
            .unwrap();
        let want = SessionInfo {
            slug: slug.clone(),
            path: dir.display().to_string(),
            agent: "codex".into(),
            instance: 1,
            account: "codex-work".into(),
        };
        assert_eq!(t.list_sessions(), vec![want.clone()]);
        git(&["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "Next", "--allow-empty"]);
        let file_base: serde_json::Value = serde_json::from_str(&t.file_panel_base(&slug).unwrap()).unwrap();
        assert_eq!(file_base["commit"], start);

        for k in ["@desk_path", "@desk_agent", "@desk_instance"] {
            t.run(&["set-option", "-u", "-t", &format!("={slug}:"), k])
                .unwrap();
        }
        assert_eq!(
            t.list_sessions()[0].agent,
            "claude",
            "untagged reads as claude"
        );
        t.retag_untagged(&["claude".into(), "codex".into()]);
        assert_eq!(t.list_sessions(), vec![want]);

        // Two accounts of the same agent stay distinct and report their account.
        let acct_a = session_slug_for_account(&dir, "claude", 1, Some("claude-work"));
        let acct_b = session_slug_for_account(&dir, "claude", 1, Some("claude-personal"));
        assert_ne!(acct_a, acct_b);
        t.new_session(&acct_a, &dir, "sleep 60", &[], "claude", 1, "claude-work")
            .unwrap();
        t.new_session(&acct_b, &dir, "sleep 60", &[], "claude", 1, "claude-personal")
            .unwrap();
        let listed = t.list_sessions();
        assert_eq!(
            listed.iter().find(|s| s.slug == acct_a).map(|s| s.account.as_str()),
            Some("claude-work")
        );
        assert_eq!(
            listed.iter().find(|s| s.slug == acct_b).map(|s| s.account.as_str()),
            Some("claude-personal")
        );

        // A server started by `pnpm tauri dev` keeps the script's variables.
        for (k, v) in [
            ("npm_command", "run-script"),
            ("COREPACK_ROOT", "/x"),
            ("KEEP_ME", "1"),
        ] {
            t.run(&["set-environment", "-g", k, v]).unwrap();
        }
        t.clean_global_env();
        let env = t.run(&["show-environment", "-g"]).unwrap();
        assert!(
            !env.contains("COREPACK_ROOT=") && !env.contains("npm_command="),
            "{env}"
        );
        assert!(env.contains("KEEP_ME=1"));

        // One started by a Desk from an AppImage hands its libraries to every new session.
        #[cfg(target_os = "linux")]
        {
            for (k, v) in [("APPDIR", "/tmp/.mount_old"), ("LD_LIBRARY_PATH", "/tmp/.mount_old/usr/lib/:"), ("XDG_DATA_DIRS", "/tmp/.mount_old/usr/share:/usr/share/gnome")] {
                t.run(&["set-environment", "-g", k, v]).unwrap();
            }
            t.clean_global_env();
            let env = t.run(&["show-environment", "-g"]).unwrap();
            assert!(!env.contains(".mount_old") && env.contains("XDG_DATA_DIRS=/usr/share/gnome\n") && env.contains("KEEP_ME=1"), "{env}");
        }

        // Right click: tmux's menu is gone, also from a server started before.
        let right_click = |t: &Tmux| t.run(&["list-keys", "-T", "root"]).unwrap();
        assert!(!right_click(&t).contains("display-menu"), "{}", right_click(&t));
        t.run(&["unbind", "-n", "MouseDown3Pane"]).unwrap();
        t.run(&["bind", "-n", "MouseDown3Pane", "display-menu", "x", "", ""]).unwrap();
        t.reload_config(false);
        assert!(!right_click(&t).contains("display-menu"), "{}", right_click(&t));
        // ...and comes back when turned on in Options, then goes again.
        t.reload_config(true);
        assert!(right_click(&t).contains("Horizontal Split"), "{}", right_click(&t));
        assert!(!right_click(&t).contains("display-menu -T"), "{}", right_click(&t));
        t.reload_config(false);
        assert!(!right_click(&t).contains("display-menu"), "{}", right_click(&t));
        // Remote pane commands (`capture`, `send_text`, `send_key`) need `={slug}:`.
        let io_slug = session_slug(&dir, "shell", 2);
        t.new_session(
            &io_slug,
            &dir,
            r#"printf 'ready\n'; IFS= read -r line; printf 'GOT:%s\n' "$line"; IFS= read -r k; printf 'AFTER_ENTER\n'; sleep 60"#,
            &[],
            "shell",
            2,
            "",
        )
        .unwrap();
        let wait_for = |needle: &str| {
            let mut out = String::new();
            for _ in 0..40 {
                out = t.capture(&io_slug, 50).unwrap();
                if out.contains(needle) {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            panic!("timed out waiting for {needle:?}; captured: {out:?}");
        };
        wait_for("ready");
        t.send_text(&io_slug, "hello-remote").unwrap();
        wait_for("GOT:hello-remote");
        t.send_key(&io_slug, "Escape").unwrap();
        t.send_key(&io_slug, "Enter").unwrap();
        wait_for("AFTER_ENTER");

        let restored = t.capture_restore(&io_slug).unwrap();
        assert!(
            restored.ansi.contains("ready") && restored.ansi.contains("AFTER_ENTER"),
            "restore must keep history, got {:?}",
            restored.ansi
        );
        assert!(restored.cols > 0 && restored.rows > 0);

        let _ = t.run(&["kill-server"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_full_screen_program_is_restored_as_it_is_now() {
        let dir = tempfile::tempdir().unwrap();
        if !crate::background::command("tmux").arg("-V").output().is_ok_and(|o| o.status.success()) {
            eprintln!("skipped: no tmux");
            return;
        }
        let t = Tmux::private_for_chat_test(dir.path());
        // Agents draw on the alternate screen; what the shell showed before them is not what is on it now.
        t.new_session("full", dir.path(), r"printf 'before\n\033[?1049h\033[Htop\033[3;1Hprompt'; sleep 60", &[], "shell", 0, "").unwrap();
        let mut got = t.capture_restore("full").unwrap();
        for _ in 0..100 {
            if got.alternate && got.cursor_y == 2 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
            got = t.capture_restore("full").unwrap();
        }
        let _ = t.run(&["kill-server"]);
        assert!(got.alternate && got.ansi.contains("prompt") && !got.ansi.contains("before"), "{:?}", got.ansi);
        // One line too many would move everything a row up, away from the cursor.
        let lines: Vec<_> = got.ansi.split('\n').collect();
        assert!(lines.len() <= got.rows as usize && lines[got.cursor_y as usize].contains("prompt"), "{lines:?}");
    }

    #[cfg(unix)]
    #[test]
    fn capture_restore_rejects_an_invalid_pane() {
        use std::{fs, os::unix::fs::PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("tmux");
        fs::write(
            &bin,
            r#"#!/bin/sh
    cd "$(dirname "$0")" || exit 1
    shift 5
    if [ "$1" = display-message ]; then echo 'not-a-pane'; exit; fi
    printf '%s\n' "$*" >> log
    "#,
        )
        .unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
        let t = Tmux::new(dir.path(), bin).unwrap();
        assert!(t.capture_restore("unit").is_err());
        assert!(!dir.path().join("log").exists());
    }
}
