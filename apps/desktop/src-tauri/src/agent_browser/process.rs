//! One visible browser process. Only Desk's child may be stopped; never attach
//! to a browser just because something answers on a previously used port.

use super::profiles;
use crate::browser::{self, Browser};
use futures_util::SinkExt;
use serde::{Deserialize, Serialize};
use std::fs;
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tokio_websockets::{ClientBuilder, Message};

/// Persistent record of a browser process launched by Desk GUI or CLI so
/// Disable, remove, refresh and endpoint verification know exact ownership.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct TrackedBrowser {
    /// Desk profile id, or `None` for the manual blank profile.
    pub profile_id: Option<String>,
    pub user_data_dir: PathBuf,
    pub pid: u32,
    pub port: u16,
    pub ws: String,
}

pub(super) struct Detached {
    pub pid: Option<u32>,
    pub ws: String,
    pub reused: bool,
}

pub(super) fn reserve(port: u16) -> Result<TcpListener, String> {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).map_err(|e| tr!(
        format!("Nie można otworzyć portu 127.0.0.1:{port} dla Desk. Sprawdź, czy przeglądarka Desk jest zamknięta. {e}"),
        format!("Cannot open Desk port 127.0.0.1:{port}. Check that the Desk browser is closed. {e}")
    ))
}

fn command_with_mode(
    browser: &Browser,
    profile: &Path,
    profile_folder: &str,
    port: Option<u16>,
    headless: bool,
    page: &str,
) -> Command {
    // Launch the bundle executable directly so we own the actual browser
    // process, even if a different profile is already running on macOS.
    let exe = browser::executable(browser);
    let mut cmd = Command::new(exe);
    let mut data = std::ffi::OsString::from("--user-data-dir=");
    data.push(profile);
    cmd.arg(data)
        .arg(format!("--profile-directory={profile_folder}"))
        .args([
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-mode",
        ]);
    if headless {
        cmd.args([
            "--headless=new",
            "--window-size=1280,820",
        ]);
    }
    if let Some(port) = port {
        cmd.arg("--remote-debugging-address=127.0.0.1")
            .arg(format!("--remote-debugging-port={port}"));
    }
    // Exactly one page: a hidden Chromium without DevTools exits when it gets two.
    cmd.arg(page)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd
}

#[cfg(test)]
fn command(browser: &Browser, profile: &Path, profile_folder: &str, port: Option<u16>) -> Command {
    command_with_mode(browser, profile, profile_folder, port, false, "about:blank")
}

pub(super) fn endpoint(port: u16) -> Option<String> {
    let response = ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout(Duration::from_millis(450))
        .build()
        .get(&format!("http://127.0.0.1:{port}/json/version"))
        .call()
        .ok()?;
    if response.status() != 200 {
        return None;
    }
    use std::io::Read;
    let json: serde_json::Value = serde_json::from_reader(response.into_reader().take(16384)).ok()?;
    let ws = json["webSocketDebuggerUrl"].as_str()?;
    let id = ws.strip_prefix(&format!("ws://127.0.0.1:{port}/devtools/browser/"))?;
    (!id.is_empty() && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')).then(|| ws.to_owned())
}

/// Read Chromium's `<user-data-dir>/DevToolsActivePort` (port + `/devtools/browser/<id>`),
/// rejecting symlinks and malformed content.
pub(super) fn devtools_active_port(profile: &Path) -> Option<(u16, String)> {
    let path = profile.join("DevToolsActivePort");
    let meta = fs::symlink_metadata(&path).ok()?;
    if profiles::is_link(&meta) || !meta.is_file() || meta.len() > 4096 {
        return None;
    }
    let text = fs::read_to_string(&path).ok()?;
    let mut lines = text.lines();
    let port: u16 = lines.next()?.trim().parse().ok()?;
    if port == 0 {
        return None;
    }
    let ws_path = lines.next()?.trim();
    let id = ws_path.strip_prefix("/devtools/browser/")?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return None;
    }
    Some((port, format!("ws://127.0.0.1:{port}{ws_path}")))
}

#[cfg(unix)]
pub(super) fn pid_alive(pid: u32) -> bool {
    let Ok(raw) = i32::try_from(pid) else {
        return false;
    };
    if raw <= 0 {
        return false;
    }
    // SAFETY: signal 0 checks process existence without delivering a signal.
    let rc = unsafe { libc::kill(raw, 0) };
    if rc == 0 {
        return true;
    }
    matches!(
        std::io::Error::last_os_error().raw_os_error(),
        Some(libc::EPERM)
    )
}

/// Verify that a live listener on `127.0.0.1:<port>` serving `ws` belongs to
/// `profile`: matches `<profile>/DevToolsActivePort` when present, or matches a
/// live `recorded` entry for the exact same `user_data_dir`, `port` and `ws`.
pub(super) fn verify_profile_endpoint(
    profile: &Path,
    port: u16,
    ws: &str,
    recorded: Option<&TrackedBrowser>,
) -> bool {
    if let Some((file_port, file_ws)) = devtools_active_port(profile) {
        return file_port == port && file_ws == ws;
    }
    if let Some(rec) = recorded
        && rec.port == port
        && rec.ws == ws
        && rec.user_data_dir == profile
    {
        #[cfg(unix)]
        return pid_alive(rec.pid);
        #[cfg(not(unix))]
        return rec.pid > 0;
    }
    false
}

pub(super) fn is_tracked_alive(entry: &TrackedBrowser) -> bool {
    if !entry.ws.is_empty() && entry.port != 0 {
        return endpoint(entry.port).as_deref() == Some(entry.ws.as_str());
    }
    #[cfg(unix)]
    {
        if let Ok(raw) = i32::try_from(entry.pid)
            && raw > 0
        {
            return pid_alive(entry.pid)
                && profiles::singleton_lock_pid(&entry.user_data_dir) == Some(raw);
        }
    }
    false
}

fn send_browser_close(ws: &str) {
    // Ask Chromium to flush its profile before exiting. Use only the exact
    // browser endpoint captured at launch, never a new endpoint on this port.
    tauri::async_runtime::block_on(async {
        let _ = tokio::time::timeout(Duration::from_secs(1), async {
            let client = ClientBuilder::new().uri(ws).ok()?;
            let (mut socket, _) = client.connect().await.ok()?;
            socket
                .send(Message::text(r#"{"id":1,"method":"Browser.close"}"#))
                .await
                .ok()
        })
        .await;
    });
}

fn verify_pid_owns_profile(entry: &TrackedBrowser) -> bool {
    if entry.pid == 0 || entry.pid == std::process::id() {
        return false;
    }
    #[cfg(unix)]
    {
        let Ok(raw) = i32::try_from(entry.pid) else {
            return false;
        };
        raw > 0 && profiles::singleton_lock_pid(&entry.user_data_dir) == Some(raw)
    }
    #[cfg(windows)]
    {
        devtools_active_port(&entry.user_data_dir)
            .is_some_and(|(p, ws)| p == entry.port && ws == entry.ws)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = entry;
        false
    }
}

#[cfg(unix)]
fn force_kill_pid(pid: u32) -> Result<(), String> {
    let Ok(raw) = i32::try_from(pid) else {
        return Ok(());
    };
    if raw <= 0 {
        return Ok(());
    }
    // SAFETY: `raw` is a positive PID verified to own this Desk browser profile.
    let rc = unsafe { libc::kill(raw, libc::SIGTERM) };
    if rc != 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
        return Ok(());
    }
    let start = Instant::now();
    while pid_alive(pid) && start.elapsed() < Duration::from_secs(1) {
        std::thread::sleep(Duration::from_millis(50));
    }
    if pid_alive(pid) {
        // SAFETY: `raw` is still alive and verified to own this Desk browser profile.
        let _ = unsafe { libc::kill(raw, libc::SIGKILL) };
        let wait = Instant::now();
        while pid_alive(pid) && wait.elapsed() < Duration::from_secs(1) {
            std::thread::sleep(Duration::from_millis(25));
        }
    }
    Ok(())
}

#[cfg(windows)]
fn force_kill_pid(pid: u32) -> Result<(), String> {
    if pid == 0 {
        return Ok(());
    }
    let _ = Command::new("taskkill.exe")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    Ok(())
}

#[cfg(not(any(unix, windows)))]
fn force_kill_pid(_pid: u32) -> Result<(), String> {
    Ok(())
}

/// Shut down a previously tracked browser process (launched by Desk GUI or CLI).
/// Refuses to signal any PID whose DevTools endpoint or profile lock does not match.
pub(super) fn stop_tracked(entry: &TrackedBrowser) -> Result<(), String> {
    if !entry.ws.is_empty() && entry.port != 0 {
        if endpoint(entry.port).as_deref() != Some(entry.ws.as_str()) {
            return Ok(());
        }
        send_browser_close(&entry.ws);
        let start = Instant::now();
        while endpoint(entry.port).as_deref() == Some(entry.ws.as_str())
            && start.elapsed() < Duration::from_secs(4)
        {
            std::thread::sleep(Duration::from_millis(50));
        }
        if endpoint(entry.port).as_deref() == Some(entry.ws.as_str())
            && verify_pid_owns_profile(entry)
        {
            force_kill_pid(entry.pid)?;
        }
        return Ok(());
    }
    #[cfg(unix)]
    if verify_pid_owns_profile(entry) {
        force_kill_pid(entry.pid)?;
    }
    Ok(())
}

pub(super) struct Running {
    pub browser: Browser,
    child: Child,
    debugger: Option<(u16, String)>,
    headless: bool,
}

impl Running {
    pub fn start(
        browser: Browser,
        profile: &Path,
        profile_folder: &str,
        port: Option<u16>,
    ) -> Result<Self, String> {
        Self::start_with_mode(browser, profile, profile_folder, port, false)
    }

    pub fn start_headless(
        browser: Browser,
        profile: &Path,
        profile_folder: &str,
        port: u16,
    ) -> Result<Self, String> {
        Self::start_with_mode(browser, profile, profile_folder, Some(port), true)
    }

    /// An ordinary window on `url`, without DevTools.
    pub fn start_page(browser: Browser, profile: &Path, url: &str) -> Result<Self, String> {
        let cmd = command_with_mode(&browser, profile, "Default", None, false, url);
        Self::spawn(browser, cmd, None, false)
    }

    #[cfg(test)]
    pub fn start_page_hidden(browser: Browser, profile: &Path, url: &str) -> Result<Self, String> {
        let cmd = command_with_mode(&browser, profile, "Default", None, true, url);
        Self::spawn(browser, cmd, None, true)
    }

    /// A hidden start that still has the cookies of the last window: without its pages Chromium drops those without a date.
    pub fn start_to_read(browser: Browser, profile: &Path, port: u16) -> Result<Self, String> {
        let mut cmd = command_with_mode(&browser, profile, "Default", Some(port), true, "about:blank");
        cmd.arg("--restore-last-session");
        Self::spawn(browser, cmd, Some(port), true)
    }

    /// A hidden start on a copy of the person's own profile, only to read its cookies. No network at all: with their
    /// sign-ins it must not visit a site or sign anyone out there.
    pub fn start_copy(browser: Browser, profile: &Path, port: u16) -> Result<Self, String> {
        let mut cmd = command_with_mode(&browser, profile, "Default", Some(port), true, "about:blank");
        cmd.args([
            "--restore-last-session",
            "--disable-extensions",
            "--disable-sync",
            "--disable-background-networking",
            "--proxy-server=http://127.0.0.1:9",
            "--proxy-bypass-list=<-loopback>",
            "--host-resolver-rules=MAP * ~NOTFOUND",
        ]);
        Self::spawn(browser, cmd, Some(port), true)
    }

    fn start_with_mode(
        browser: Browser,
        profile: &Path,
        profile_folder: &str,
        port: Option<u16>,
        headless: bool,
    ) -> Result<Self, String> {
        let cmd = command_with_mode(&browser, profile, profile_folder, port, headless, "about:blank");
        Self::spawn(browser, cmd, port, headless)
    }

    fn spawn(browser: Browser, mut cmd: Command, port: Option<u16>, headless: bool) -> Result<Self, String> {
        // Reject a port already serving another instance before spawning.
        if let Some(port) = port {
            drop(reserve(port)?);
        }
        let child = cmd.spawn().map_err(|e| {
            tr!(
                format!("Nie udało się uruchomić {} w profilu Desk. {e}", browser.name),
                format!("Could not launch {} with the Desk profile. {e}", browser.name)
            )
        })?;
        let mut running = Self {
            browser,
            child,
            debugger: None,
            headless,
        };
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(12) {
            if !running.alive()? {
                return Err(tr!(
                    "Przeglądarka zakończyła pracę. Zamknij wszystkie okna profilu Desk i spróbuj ponownie.",
                    "The browser exited. Close all Desk profile windows and try again."
                )
                .into());
            }
            if let Some(port) = port {
                if let Some(ws) = endpoint(port) {
                    running.debugger = Some((port, ws));
                    return Ok(running);
                }
            } else if start.elapsed() >= Duration::from_millis(500) {
                return Ok(running);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        running.terminate()?;
        Err(tr!(
            "Przeglądarka Desk nie uruchomiła lokalnego DevTools. Zamknij profil Desk i spróbuj ponownie.",
            "The Desk browser did not start local DevTools. Close the Desk profile and try again."
        )
        .into())
    }

    /// Spawn a browser for a CLI/MCP invocation and leave it running once
    /// local DevTools responds on `127.0.0.1:<port>`. Reuses an existing
    /// listener only after verifying it belongs to `profile`.
    pub fn start_detached(
        browser: &Browser,
        profile: &Path,
        profile_folder: &str,
        port: u16,
        recorded: Option<&TrackedBrowser>,
    ) -> Result<Detached, String> {
        if let Some(ws) = endpoint(port) {
            if verify_profile_endpoint(profile, port, &ws, recorded) {
                let pid = recorded
                    .filter(|r| r.port == port && r.ws == ws && r.user_data_dir == profile)
                    .map(|r| r.pid);
                return Ok(Detached {
                    pid,
                    ws,
                    reused: true,
                });
            }
            return Err(tr!(
                format!(
                    "Port 127.0.0.1:{port} jest już zajęty przez inny proces lub profil. Odmówiono podłączenia."
                ),
                format!(
                    "Port 127.0.0.1:{port} is already used by another process or profile. Refusing to attach."
                )
            ));
        }
        let mut running = Self::start_headless(browser.clone(), profile, profile_folder, port)?;
        let pid = running.child.id();
        let ws = running
            .debugger
            .take()
            .map(|(_, ws)| ws)
            .ok_or_else(|| "missing debugger endpoint".to_string())?;
        // Intentionally drop `Child` without killing so the browser stays alive
        // for subsequent MCP tool calls.
        drop(running.child);
        Ok(Detached {
            pid: Some(pid),
            ws,
            reused: false,
        })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    pub fn debugger_info(&self) -> Option<(u16, &str)> {
        self.debugger.as_ref().map(|(p, ws)| (*p, ws.as_str()))
    }

    pub fn is_headless(&self) -> bool {
        self.headless
    }

    pub fn alive(&mut self) -> Result<bool, String> {
        self.child
            .try_wait()
            .map(|exit| exit.is_none())
            .map_err(|e| e.to_string())
    }

    pub fn private(&self) -> bool {
        self.debugger.is_none()
    }

    pub fn reachable(&self) -> bool {
        self.debugger
            .as_ref()
            .is_some_and(|(port, ws)| endpoint(*port).as_ref() == Some(ws))
    }

    fn terminate(&mut self) -> Result<(), String> {
        if self.alive()? {
            self.child.kill().map_err(|e| e.to_string())?;
            self.child.wait().map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn stop(&mut self) -> Result<(), String> {
        let Some((_, ws)) = &self.debugger else { return Ok(()) };
        send_browser_close(ws);
        let start = Instant::now();
        while self.alive()? && start.elapsed() < Duration::from_secs(4) {
            std::thread::sleep(Duration::from_millis(50));
        }
        self.terminate()
    }

    /// Close a window without DevTools the way a person does, so that it saves its cookies first.
    pub fn quit(&mut self) -> Result<(), String> {
        #[cfg(unix)]
        if self.alive()? {
            // SAFETY: our own child, not yet waited for, so the PID is still its own.
            unsafe { libc::kill(self.pid() as i32, libc::SIGTERM) };
        }
        #[cfg(windows)]
        if self.alive()? {
            let _ = Command::new("taskkill.exe").args(["/PID", &self.pid().to_string()]).stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
        let start = Instant::now();
        while self.alive()? && start.elapsed() < Duration::from_secs(8) {
            std::thread::sleep(Duration::from_millis(50));
        }
        self.terminate()
    }

    /// Stop this child whether or not DevTools is attached (used by Disable/remove/refresh).
    pub fn stop_any(&mut self) -> Result<(), String> {
        if self.debugger.is_some() {
            self.stop()
        } else {
            self.terminate()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::IpAddr;

    #[test]
    fn only_automated_launch_has_devtools_and_both_use_the_desk_profile() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("desk profile");
        let browser = Browser {
            name: "Brave",
            path: root.path().join("Brave Browser.app"),
        };
        for (folder, port) in [("Default", None), ("Profile 2", Some(43003))] {
            let cmd = command(&browser, &profile, folder, port);
            #[cfg(target_os = "macos")]
            assert!(Path::new(cmd.get_program()).ends_with("Contents/MacOS/Brave Browser"));
            #[cfg(not(target_os = "macos"))]
            assert_eq!(cmd.get_program(), browser.path.as_os_str());
            let args = cmd.get_args().map(|a| a.to_string_lossy()).collect::<Vec<_>>();
            assert_eq!(args.iter().filter(|a| a.starts_with("--user-data-dir=")).count(), 1);
            assert!(args.contains(&format!("--user-data-dir={}", profile.display()).into()));
            assert!(args.contains(&format!("--profile-directory={folder}").into()));
            let debug: Vec<_> = args
                .iter()
                .filter(|a| a.starts_with("--remote-debugging"))
                .map(|a| a.as_ref())
                .collect();
            if port.is_some() {
                assert_eq!(
                    debug,
                    ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=43003"]
                );
            } else {
                assert!(debug.is_empty());
            }
        }
    }

    #[test]
    fn preflight_binds_only_ipv4_loopback_and_rejects_a_busy_port() {
        let socket = reserve(0).unwrap();
        let addr = socket.local_addr().unwrap();
        assert_eq!(addr.ip(), IpAddr::V4(Ipv4Addr::LOCALHOST));
        assert_ne!(addr.port(), 0);
        assert!(reserve(addr.port()).is_err());
    }

    #[test]
    fn readiness_requires_a_local_browser_websocket_on_the_selected_port() {
        for host in ["127.0.0.1", "example.invalid"] {
            let listener = reserve(0).unwrap();
            let port = listener.local_addr().unwrap().port();
            let ws = format!("ws://{host}:{port}/devtools/browser/0000-abcd");
            let body = serde_json::json!({"webSocketDebuggerUrl": ws}).to_string();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut lines = BufReader::new(&stream).lines().map(Result::unwrap);
                assert!(lines.next().unwrap().starts_with("GET /json/version "));
                for line in lines {
                    if line.is_empty() {
                        break;
                    }
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            });
            assert_eq!(endpoint(port), (host == "127.0.0.1").then_some(ws));
            server.join().unwrap();
        }
    }

    fn spawn_version_server(listener: TcpListener, ws: String, requests: usize) -> std::thread::JoinHandle<()> {
        let body = serde_json::json!({"webSocketDebuggerUrl": ws}).to_string();
        std::thread::spawn(move || {
            for _ in 0..requests {
                let (mut stream, _) = listener.accept().unwrap();
                let mut lines = BufReader::new(&stream).lines().map(Result::unwrap);
                let _ = lines.next();
                for line in lines {
                    if line.is_empty() {
                        break;
                    }
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        })
    }

    #[test]
    fn start_detached_verifies_profile_ownership_and_refuses_wrong_profile() {
        let t = tempfile::tempdir().unwrap();
        let prof_a = t.path().join("profile-a");
        let prof_b = t.path().join("profile-b");
        fs::create_dir_all(&prof_a).unwrap();
        fs::create_dir_all(&prof_b).unwrap();

        let listener = reserve(0).unwrap();
        let port = listener.local_addr().unwrap().port();
        let ws_a = format!("ws://127.0.0.1:{port}/devtools/browser/aaaa-1111");
        let ws_b = format!("ws://127.0.0.1:{port}/devtools/browser/bbbb-2222");
        fs::write(prof_a.join("DevToolsActivePort"), format!("{port}\n/devtools/browser/aaaa-1111\n")).unwrap();
        fs::write(prof_b.join("DevToolsActivePort"), format!("{port}\n/devtools/browser/bbbb-2222\n")).unwrap();

        let recorded_a = TrackedBrowser {
            profile_id: Some("brave-a".into()),
            user_data_dir: prof_a.clone(),
            pid: std::process::id(),
            port,
            ws: ws_a.clone(),
        };
        let fake = Browser {
            name: "Brave",
            path: t.path().join("nonexistent-brave"),
        };

        // Serve 3 requests: A (allowed), B with no matching ws (refused), B with A's record (refused).
        let server = spawn_version_server(listener, ws_a.clone(), 3);
        let ok = Running::start_detached(&fake, &prof_a, "Default", port, None).unwrap();
        assert!(ok.reused);
        assert_eq!(ok.ws, ws_a);
        assert!(Running::start_detached(&fake, &prof_b, "Default", port, None).is_err());
        assert!(Running::start_detached(&fake, &prof_b, "Default", port, Some(&recorded_a)).is_err());
        server.join().unwrap();

        // When DevToolsActivePort is missing on profile B, refuse even if recorded ws differs.
        fs::remove_file(prof_b.join("DevToolsActivePort")).unwrap();
        assert!(!verify_profile_endpoint(&prof_b, port, &ws_a, None));
        assert!(!verify_profile_endpoint(&prof_b, port, &ws_a, Some(&recorded_a)));
        // When DevToolsActivePort is missing on profile A, matching live record is accepted.
        fs::remove_file(prof_a.join("DevToolsActivePort")).unwrap();
        assert!(verify_profile_endpoint(&prof_a, port, &ws_a, Some(&recorded_a)));
        assert!(!verify_profile_endpoint(&prof_a, port, &ws_b, Some(&recorded_a)));
    }
}
