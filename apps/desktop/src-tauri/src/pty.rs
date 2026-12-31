//! One PTY per tile running `tmux attach` to that project's session. Output is
//! streamed to the webview as raw bytes over a Tauri channel. Closing a tile
//! kills only the attach client; the tmux session keeps running.

use portable_pty::{Child, MasterPty, PtySize, native_pty_system};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Emitter};

type Writer = Arc<Mutex<Box<dyn Write + Send>>>;

struct Pty {
    master: Box<dyn MasterPty + Send>,
    /// Own lock, so a blocked write to one PTY never holds up the others.
    writer: Writer,
    child: Box<dyn Child + Send + Sync>,
}

impl Pty {
    /// `kill` gives the client time to leave and sleeps 50 to 200 ms: never call it with the map locked or on the
    /// main thread.
    fn end(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct PtyManager {
    next: AtomicU32,
    ptys: Arc<Mutex<HashMap<u32, Pty>>>,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyExit {
    pub id: u32,
    pub slug: String,
}

fn size(cols: u16, rows: u16) -> PtySize {
    // Keep a usable minimum so hidden or grid-shrunk tiles never crush a tmux pane to 2 rows (N-12).
    PtySize {
        rows: rows.max(12),
        cols: cols.max(40),
        pixel_width: 0,
        pixel_height: 0,
    }
}

impl PtyManager {
    pub(crate) fn with_start_id(start: u32) -> Self {
        Self { next: AtomicU32::new(start), ptys: Arc::default() }
    }

    pub fn attach(
        &self,
        app: AppHandle,
        tmux: &crate::tmux::Tmux,
        slug: &str,
        cols: u16,
        rows: u16,
        on_data: Channel<Response>,
    ) -> Result<u32, String> {
        self.attach_client(
            tmux, slug, cols, rows,
            move |bytes| on_data.send(Response::new(bytes.to_vec())).is_ok(),
            move |id, slug| { let _ = app.emit("pty-exit", PtyExit { id, slug }); },
        )
    }

    /// The attach client's lifecycle is independent of the window handling its output.
    pub(crate) fn attach_client(
        &self,
        tmux: &crate::tmux::Tmux,
        slug: &str,
        cols: u16,
        rows: u16,
        on_output: impl Fn(&[u8]) -> bool + Send + 'static,
        on_exit: impl Fn(u32, String) + Send + 'static,
    ) -> Result<u32, String> {
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(|e| e.to_string())?;

        let base = tmux.command();
        let mut cmd = crate::background::pty_command(base.get_program());
        for a in base.get_args() {
            cmd.arg(a);
        }
        cmd.args(["attach-session", "-d", "-t", &format!("={slug}")]);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env_remove("TMUX");
        cmd.cwd(crate::env::home());

        let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.ptys.lock().unwrap().insert(
            id,
            Pty {
                master: pair.master,
                writer: Arc::new(Mutex::new(writer)),
                child,
            },
        );

        let ptys = self.ptys.clone();
        let slug = slug.to_string();
        std::thread::Builder::new()
            .name(format!("pty-{id}"))
            .spawn(move || {
                let mut buf = vec![0u8; 64 * 1024];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if !on_output(&buf[..n]) {
                                break;
                            }
                        }
                    }
                }
                // Out of the map first: ending the client may take a while and must not hold up the others.
                let ended = ptys.lock().unwrap().remove(&id);
                if let Some(p) = ended {
                    p.end();
                }
                on_exit(id, slug);
            })
            .map_err(|e| e.to_string())?;
        Ok(id)
    }

    /// May block while the attach client is not reading; callers run it off
    /// the main thread. The map lock is released before writing.
    pub fn write(&self, id: u32, data: &[u8]) -> Result<(), String> {
        let writer = {
            let ptys = self.ptys.lock().unwrap();
            ptys.get(&id).ok_or("no such pty")?.writer.clone()
        };
        let mut w = writer.lock().unwrap();
        w.write_all(data)
            .and_then(|_| w.flush())
            .map_err(|e| e.to_string())
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<(), String> {
        let ptys = self.ptys.lock().unwrap();
        let p = ptys.get(&id).ok_or("no such pty")?;
        p.master.resize(size(cols, rows)).map_err(|e| e.to_string())
    }

    /// Detach: end the `tmux attach` client, on a thread of its own. The
    /// reader thread then sees EOF.
    pub fn close(&self, id: u32) {
        let closed = self.ptys.lock().unwrap().remove(&id);
        if let Some(p) = closed {
            std::thread::spawn(move || p.end());
        }
    }

    pub fn close_all(&self) {
        for p in self.ptys.lock().unwrap().values() {
            // Only the signal; the reader threads clean up.
            let _ = p.child.clone_killer().kill();
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    struct Server(crate::tmux::Tmux, #[allow(dead_code)] tempfile::TempDir);
    impl Drop for Server {
        fn drop(&mut self) {
            let _ = self.0.command().arg("kill-server").output();
        }
    }

    /// Closing used to sleep in steps of 50 ms with the lock of every terminal held, on the main thread.
    #[test]
    fn closing_terminals_makes_nobody_wait() {
        if crate::background::command("tmux").arg("-V").output().is_err() {
            eprintln!("tmux not installed; skipped");
            return;
        }
        const TILES: usize = 6;
        let dir = tempfile::tempdir().unwrap();
        let tmux = crate::tmux::Tmux::new(dir.path(), "tmux".into()).unwrap().with_socket(&format!("desk-close-{}", std::process::id()));
        let server = Server(tmux, dir);
        let ptys = PtyManager::default();
        let (seen, shown) = mpsc::channel();
        let (left, gone) = mpsc::channel();
        let ids: Vec<u32> = (0..TILES).map(|i| {
            let slug = format!("s{i}");
            assert!(server.0.command().args(["new-session", "-d", "-s", &slug, "sleep 60"]).status().unwrap().success());
            let (seen, left) = (seen.clone(), left.clone());
            let id = ptys.attach_client(&server.0, &slug, 80, 24, move |_| { let _ = seen.send(i); true }, move |id, _| { let _ = left.send(id); }).unwrap();
            while shown.recv_timeout(Duration::from_secs(5)).unwrap() != i {}
            id
        }).collect();

        let start = Instant::now();
        for id in &ids {
            ptys.close(*id);
        }
        let closing = start.elapsed();
        assert!(ptys.write(ids[0], b"x").is_err(), "a closed terminal takes no input");
        let waited = start.elapsed();
        eprintln!("closing {TILES} terminals: {closing:?}, the next call after {waited:?}");
        // One sleep of the old way for each terminal would be 300 ms.
        assert!(waited < Duration::from_millis(100), "{waited:?}");

        let mut ended: Vec<u32> = ids.iter().map(|_| gone.recv_timeout(Duration::from_secs(5)).unwrap()).collect();
        ended.sort();
        assert_eq!(ended, ids);
        assert!(ptys.ptys.lock().unwrap().is_empty());
        // Only the views are closed, the sessions go on.
        let live = server.0.command().args(["list-sessions", "-F", "#{session_name}"]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&live.stdout).lines().count(), TILES);
    }
}
