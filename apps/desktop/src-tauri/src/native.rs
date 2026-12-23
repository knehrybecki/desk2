//! Sessions held by desk itself, for Windows (no tmux there): each session is
//! a process in a pseudo terminal (ConPTY) owned by this process. Tiles attach
//! and detach like with tmux: an attach replays the recent output, then
//! streams. Sessions end when desk quits.
//!
//! The same code runs on macOS/Linux (portable-pty), so it is tested there.

use crate::tmux::SessionInfo;
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Output kept per session for a tile that attaches later.
const SCROLLBACK: usize = 2 * 1024 * 1024;

/// Receives output; returns false when the viewer is gone.
pub type Sink = Box<dyn Fn(Vec<u8>) -> bool + Send>;
/// Called with the slug and the viewer ids when a session's process exits.
pub type OnExit = Arc<dyn Fn(&str, Vec<u32>) + Send + Sync>;

struct Shared {
    scrollback: Vec<u8>,
    sinks: HashMap<u32, Sink>,
}

struct Session {
    info: SessionInfo,
    file_panel_base: Option<String>,
    /// Taken (closing the pseudo console) when the process exits: on Windows
    /// the output pipe only ends then.
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    child: Mutex<Box<dyn Child + Send + Sync>>,
    shared: Mutex<Shared>,
}

pub struct Native {
    sessions: Arc<Mutex<HashMap<String, Arc<Session>>>>,
    /// Viewer id -> session slug.
    viewers: Arc<Mutex<HashMap<u32, String>>>,
    next: AtomicU32,
    on_exit: OnExit,
    /// Held from the "exists?" check to the insert, so two opens of the same
    /// session cannot both start a process.
    starting: Mutex<()>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows: rows.max(2),
        cols: cols.max(10),
        pixel_width: 0,
        pixel_height: 0,
    }
}

impl Native {
    pub fn new(on_exit: OnExit) -> Self {
        Self {
            sessions: Arc::default(),
            viewers: Arc::default(),
            next: AtomicU32::new(0),
            on_exit,
            starting: Mutex::new(()),
        }
    }

    pub fn list(&self) -> Vec<SessionInfo> {
        let mut v: Vec<SessionInfo> = self
            .sessions
            .lock()
            .unwrap()
            .values()
            .map(|s| s.info.clone())
            .collect();
        v.sort_by(|a, b| a.slug.cmp(&b.slug));
        v
    }

    /// The first process of every session.
    pub fn pids(&self) -> Vec<(String, u32)> {
        let sessions = self.sessions.lock().unwrap();
        sessions.iter().filter_map(|(slug, s)| Some((slug.clone(), s.child.lock().unwrap().process_id()?))).collect()
    }

    pub fn has(&self, slug: &str) -> bool {
        self.sessions.lock().unwrap().contains_key(slug)
    }

    pub fn file_panel_base(&self, slug: &str) -> Option<String> {
        self.sessions.lock().unwrap().get(slug)?.file_panel_base.clone()
    }

    /// Start `argv` in `cwd` as session `slug`.
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        &self,
        slug: &str,
        cwd: &Path,
        argv: &[String],
        env: &[(&str, String)],
        agent: &str,
        instance: u32,
        account: &str,
    ) -> Result<(), String> {
        let _starting = self.starting.lock().unwrap();
        if self.has(slug) {
            return Err(format!("session {slug} already exists"));
        }
        let (program, args) = argv.split_first().ok_or("empty command")?;
        let pair = native_pty_system()
            .openpty(size(200, 50))
            .map_err(|e| e.to_string())?;
        let mut cmd = CommandBuilder::new(program);
        cmd.args(args);
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        for (k, v) in env {
            cmd.env(k, v);
        }
        let file_panel_base = crate::file_panel::Baseline::capture(cwd);
        let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let session = Arc::new(Session {
            file_panel_base,
            info: SessionInfo {
                slug: slug.to_string(),
                path: cwd.display().to_string(),
                agent: agent.to_string(),
                instance,
                account: account.to_string(),
            },
            master: Mutex::new(Some(pair.master)),
            writer: Mutex::new(Some(writer)),
            child: Mutex::new(child),
            shared: Mutex::new(Shared {
                scrollback: Vec::new(),
                sinks: HashMap::new(),
            }),
        });
        self.sessions
            .lock()
            .unwrap()
            .insert(slug.to_string(), session.clone());

        let out = session.clone();
        std::thread::Builder::new()
            .name(format!("session-out-{slug}"))
            .spawn(move || {
                let mut buf = vec![0u8; 64 * 1024];
                // ConPTY asks for the cursor position once at start and waits for
                // the answer. Answer it here: no tile may be open yet, and a reply
                // from a tile replaying the scrollback later would be typed in.
                let mut startup_query = cfg!(windows);
                while let Ok(mut n @ 1..) = reader.read(&mut buf) {
                    if startup_query && let Some(at) = find(&buf[..n], CURSOR_QUERY) {
                        startup_query = false;
                        buf.copy_within(at + CURSOR_QUERY.len()..n, at);
                        n -= CURSOR_QUERY.len();
                        if let Some(w) = out.writer.lock().unwrap().as_mut() {
                            let _ = w.write_all(b"\x1b[1;1R");
                        }
                        if n == 0 {
                            continue;
                        }
                    }
                    let mut sh = out.shared.lock().unwrap();
                    sh.scrollback.extend_from_slice(&buf[..n]);
                    if sh.scrollback.len() > SCROLLBACK {
                        let cut = sh.scrollback.len() - SCROLLBACK;
                        sh.scrollback.drain(..cut);
                    }
                    sh.sinks.retain(|_, sink| sink(buf[..n].to_vec()));
                }
            })
            .map_err(|e| e.to_string())?;

        // Watch the process (not the output, which on Windows stays open).
        let sessions = self.sessions.clone();
        let viewers = self.viewers.clone();
        let on_exit = self.on_exit.clone();
        let slug = slug.to_string();
        std::thread::Builder::new()
            .name(format!("session-wait-{slug}"))
            .spawn(move || {
                loop {
                    let exited = session.child.lock().unwrap().try_wait();
                    if !matches!(exited, Ok(None)) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(250));
                }
                std::thread::sleep(Duration::from_millis(150)); // last output
                session.writer.lock().unwrap().take();
                session.master.lock().unwrap().take();
                sessions.lock().unwrap().remove(&slug);
                let ids: Vec<u32> = session
                    .shared
                    .lock()
                    .unwrap()
                    .sinks
                    .drain()
                    .map(|(id, _)| id)
                    .collect();
                viewers.lock().unwrap().retain(|_, s| *s != slug);
                on_exit(&slug, ids);
            })
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn kill(&self, slug: &str) -> Result<(), String> {
        let s = self
            .sessions
            .lock()
            .unwrap()
            .get(slug)
            .cloned()
            .ok_or_else(|| format!("no session {slug}"))?;
        s.child.lock().unwrap().kill().map_err(|e| e.to_string())
    }

    pub fn kill_all(&self) {
        let all: Vec<Arc<Session>> = self.sessions.lock().unwrap().values().cloned().collect();
        for s in all {
            let _ = s.child.lock().unwrap().kill();
        }
    }

    /// Show the session in a tile: the recent output first, then live output.
    pub fn attach(&self, slug: &str, cols: u16, rows: u16, sink: Sink) -> Result<u32, String> {
        let s = self.session(slug)?;
        if let Some(m) = s.master.lock().unwrap().as_ref() {
            let _ = m.resize(size(cols, rows));
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let mut sh = s.shared.lock().unwrap();
        if !sh.scrollback.is_empty() && !sink(for_replay(&sh.scrollback)) {
            return Err("viewer closed".into());
        }
        sh.sinks.insert(id, sink);
        self.viewers.lock().unwrap().insert(id, slug.to_string());
        Ok(id)
    }

    /// Recent output kept for a tile, used when a background tab is shown again.
    pub fn capture_restore(&self, slug: &str) -> Result<crate::tmux::PaneRestore, String> {
        let s = self.session(slug)?;
        let sh = s.shared.lock().unwrap();
        Ok(crate::tmux::PaneRestore {
            ansi: String::from_utf8_lossy(&for_replay(&sh.scrollback)).into_owned(),
            cursor_x: 0,
            cursor_y: 0,
            cols: 80,
            rows: 24,
            alternate: false,
        })
    }

    /// Close a tile; the session keeps running.
    pub fn detach(&self, id: u32) {
        if let Some(slug) = self.viewers.lock().unwrap().remove(&id)
            && let Ok(s) = self.session(&slug)
        {
            s.shared.lock().unwrap().sinks.remove(&id);
        }
    }

    pub fn write(&self, id: u32, data: &[u8]) -> Result<(), String> {
        let s = self.session_of(id)?;
        let mut guard = s.writer.lock().unwrap();
        let w = guard.as_mut().ok_or("session ended")?;
        w.write_all(data)
            .and_then(|_| w.flush())
            .map_err(|e| e.to_string())
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<(), String> {
        let s = self.session_of(id)?;
        let guard = s.master.lock().unwrap();
        let m = guard.as_ref().ok_or("session ended")?;
        m.resize(size(cols, rows)).map_err(|e| e.to_string())
    }

    fn session(&self, slug: &str) -> Result<Arc<Session>, String> {
        self.sessions
            .lock()
            .unwrap()
            .get(slug)
            .cloned()
            .ok_or_else(|| format!("no session {slug}"))
    }

    fn session_of(&self, id: u32) -> Result<Arc<Session>, String> {
        let slug = self
            .viewers
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or("no such pty")?;
        self.session(&slug)
    }
}

/// Earlier output to show again, without the clipboard writes in it (OSC 52): what was
/// copied then must not replace what the person has copied since.
fn for_replay(output: &[u8]) -> Vec<u8> {
    const START: &[u8] = b"\x1b]52;";
    let mut kept = Vec::with_capacity(output.len());
    let mut rest = output;
    while let Some(at) = find(rest, START) {
        // The data is base64; it ends with BEL or ESC \. Without an end the rest is still on its way.
        let Some(end) = rest[at + START.len()..].iter().position(|b| matches!(b, 0x07 | 0x1b)) else {
            break;
        };
        kept.extend_from_slice(&rest[..at]);
        rest = &rest[at + START.len()..];
        rest = rest[end..].strip_prefix(b"\x07").or(rest[end..].strip_prefix(b"\x1b\\")).unwrap_or(&rest[end..]);
    }
    kept.extend_from_slice(rest);
    kept
}

/// Device Status Report: "where is the cursor?"
const CURSOR_QUERY: &[u8] = b"\x1b[6n";

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn collect(rx: &mpsc::Receiver<Vec<u8>>, until: &str) -> String {
        let mut out = String::new();
        while !out.contains(until) {
            match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(b) => out.push_str(&String::from_utf8_lossy(&b)),
                Err(_) => panic!("timed out waiting for {until:?}; got {out:?}"),
            }
        }
        out
    }

    /// A shell that prints "start", then echoes what is typed (sh, or cmd.exe on Windows).
    fn echo_shell() -> (Vec<String>, &'static [u8]) {
        if cfg!(windows) {
            (
                ["cmd.exe", "/Q", "/K", "echo start"]
                    .map(String::from)
                    .to_vec(),
                b"echo hello\r\n",
            )
        } else {
            (
                ["sh", "-c", "echo start; cat"].map(String::from).to_vec(),
                b"hello\n",
            )
        }
    }

    fn long_running() -> Vec<String> {
        if cfg!(windows) {
            ["ping", "-n", "30", "127.0.0.1"].map(String::from).to_vec()
        } else {
            ["sh", "-c", "sleep 30"].map(String::from).to_vec()
        }
    }

    fn sink(tx: mpsc::Sender<Vec<u8>>) -> Sink {
        Box::new(move |b| tx.send(b).is_ok())
    }

    #[test]
    fn sessions_outlive_tiles_and_replay_output() {
        let (exit_tx, exit_rx) = mpsc::channel();
        let exit_tx = Mutex::new(exit_tx);
        let n = Native::new(Arc::new(move |slug, ids| {
            let _ = exit_tx.lock().unwrap().send((slug.to_string(), ids));
        }));
        let tmp = tempfile::tempdir().unwrap();
        let (argv, typed) = echo_shell();
        n.start(
            "s1",
            tmp.path(),
            &argv,
            &[("DESK_X", "1".into())],
            "shell",
            2,
            "",
        )
        .unwrap();
        let info = &n.list()[0];
        assert_eq!(
            (info.agent.as_str(), info.instance, info.account.as_str()),
            ("shell", 2, "")
        );

        // First tile: sees output, types, closes. The session keeps running.
        let (tx, rx) = mpsc::channel();
        let a = n.attach("s1", 80, 24, sink(tx)).unwrap();
        collect(&rx, "start");
        n.write(a, typed).unwrap();
        collect(&rx, "hello");
        n.detach(a);
        assert!(n.has("s1"));

        // Second tile: gets the earlier output replayed, then live output.
        let (tx, rx) = mpsc::channel();
        let b = n.attach("s1", 100, 30, sink(tx)).unwrap();
        let replay = collect(&rx, "hello");
        assert!(replay.contains("start"));
        n.resize(b, 120, 40).unwrap();
        assert!(n.write(a, b"x").is_err(), "closed tile cannot type");

        n.kill("s1").unwrap();
        let (slug, ids) = exit_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!((slug.as_str(), ids), ("s1", vec![b]));
        assert!(!n.has("s1"));
        assert!(n.attach("s1", 80, 24, Box::new(|_| true)).is_err());
    }

    #[test]
    fn a_replay_does_not_copy_again() {
        assert_eq!(for_replay(b"a\x1b]52;c;c3Rhcnk=\x07b\x1b]52;c;eA==\x1b\\c\x1b[0m"), b"abc\x1b[0m");
        assert_eq!(for_replay(b"a\x1b]52;c;c3Rh\x1b[1mb"), b"a\x1b[1mb");
        assert_eq!(for_replay(b"a\x1b]52;c;c3Rh"), b"a\x1b]52;c;c3Rh");
        assert_eq!(for_replay(b"plain \x1b]7501;x\x07"), b"plain \x1b]7501;x\x07");
    }

    #[test]
    fn the_same_session_starts_once() {
        let n = Arc::new(Native::new(Arc::new(|_, _| {})));
        let tmp = tempfile::tempdir().unwrap();
        let argv = long_running();
        let ok: usize = std::thread::scope(|s| {
            let runs: Vec<_> = (0..8)
                .map(|_| s.spawn(|| n.start("dup", tmp.path(), &argv, &[], "shell", 0, "").is_ok()))
                .collect();
            runs.into_iter()
                .map(|r| usize::from(r.join().unwrap()))
                .sum()
        });
        assert_eq!(ok, 1);
        n.kill_all();
    }

    #[test]
    fn sessions_of_two_accounts_are_distinct_and_tagged() {
        let n = Native::new(Arc::new(|_, _| {}));
        let tmp = tempfile::tempdir().unwrap();
        let argv = long_running();
        let slug_a = crate::tmux::session_slug_for_account(tmp.path(), "claude", 1, Some("claude-work"));
        let slug_b = crate::tmux::session_slug_for_account(tmp.path(), "claude", 1, Some("claude-personal"));
        assert_ne!(slug_a, slug_b);
        n.start(&slug_a, tmp.path(), &argv, &[], "claude", 1, "claude-work")
            .unwrap();
        n.start(&slug_b, tmp.path(), &argv, &[], "claude", 1, "claude-personal")
            .unwrap();
        let listed = n.list();
        assert_eq!(listed.len(), 2);
        assert_eq!(
            listed.iter().find(|s| s.slug == slug_a).map(|s| s.account.as_str()),
            Some("claude-work")
        );
        assert_eq!(
            listed.iter().find(|s| s.slug == slug_b).map(|s| s.account.as_str()),
            Some("claude-personal")
        );
        n.kill_all();
    }
}
