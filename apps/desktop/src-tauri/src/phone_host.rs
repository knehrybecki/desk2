//! Carries out what a paired phone asked for (`phone.rs`), through the same code as the window.
//! `remote.rs` has already checked the right, Desk's lock and that the phone is still paired.

use crate::phone::{self, Action, Block, PowerAct};
use crate::{App, AppCoffee, accounts, agents, automations, chat_mcp, coffee, cpu, env, lock, mirror, orchestrator, remote, screen};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;

/// How much of a conversation the phone gets, and how much is read for one line in the list.
const CHAT_BYTES: u64 = 6 * 1024 * 1024;
const LINE_BYTES: u64 = 256 * 1024;

pub(crate) fn run(app: &AppHandle, action: Action) -> Result<Value, String> {
    match action {
        Action::Computer => Ok(computer(app)),
        Action::Overview => Ok(overview(app)),
        Action::Chat { slug, after } => chat(app, &slug, after.as_deref()),
        Action::Say { slug, text, files } => {
            // Only what this phone sent: the message must not point the agent at any other file.
            let sent = uploads();
            if files.iter().any(|f| !Path::new(f).starts_with(&sent) || f.contains("..")) {
                return Err("not a file from this phone".into());
            }
            app.state::<App>().sessions.paste_text(&slug, &mirror::compose(&text, &files))?;
            done()
        }
        Action::Interrupt { slug } => {
            app.state::<App>().sessions.chat_tmux()?.send_key(&slug, "Escape")?;
            done()
        }
        Action::Key { slug, key } => {
            app.state::<App>().sessions.chat_tmux()?.send_key(&slug, &key)?;
            done()
        }
        Action::CloseSession { slug } => {
            crate::kill_session(app.clone(), app.state(), app.state(), slug)?;
            done()
        }
        Action::Choices => Ok(choices(app)),
        Action::NewSession { project, agent, branch, task } => new_session(app, project, agent, branch, task),
        Action::Bots => Ok(bots(app)),
        Action::RunBot { id } => {
            crate::automations_run_now(app.clone(), app.state(), app.state(), id)?;
            done()
        }
        Action::Usage => Ok(usage(app)),
        Action::Power { act } => {
            power(act)?;
            done()
        }
        Action::Unlock { password } => {
            screen::phone_unlock(&password.0)?;
            done()
        }
        Action::KeepAwake { on } => {
            app.state::<lock::Lock>().begin_unlocked()?;
            app.state::<AppCoffee>().0.set(if on { coffee::Level::Awake } else { coffee::Level::Off })?;
            done()
        }
        Action::Screen { width, after } => screen::phone_look(app, width, after.as_deref()),
        Action::Input { events } => {
            screen::phone_input(app, &events)?;
            done()
        }
        // An empty clipboard, or a picture in it, is no error on a phone.
        Action::Clipboard => Ok(json!({ "text": app.clipboard().read_text().unwrap_or_default() })),
        Action::SetClipboard { text } => {
            app.clipboard().write_text(text).map_err(|e| e.to_string())?;
            done()
        }
        Action::Files { path } => phone::list_files(&phone::allowed_path(&path, &folders(app), &env::home())?),
        Action::ReadFile { path } => phone::read_file(&phone::allowed_path(&path, &folders(app), &env::home())?),
        Action::Upload { id, name, offset, data } => {
            use base64::Engine;
            let data = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
            Ok(json!({ "path": phone::upload(&uploads(), &id, &name, offset, &data)? }))
        }
    }
}

fn done() -> Result<Value, String> {
    Ok(json!({}))
}

fn uploads() -> PathBuf {
    env::support_dir().join("phone-files")
}

/// Projects that Desk knows and the folders of open sessions.
fn folders(app: &AppHandle) -> Vec<PathBuf> {
    let (home, layout, workflows) = crate::call_project_sources(app);
    let mut all = crate::known_project_paths(&home, &layout, workflows);
    all.extend(crate::open_session_paths(app));
    all
}

// ---------------------------------------------------------------- computer ----

fn computer(app: &AppHandle) -> Value {
    let permissions = screen::screen_permissions();
    json!({
        "name": crate::computer_name(),
        "os": remote::host_os(),
        "locked": app.state::<lock::Lock>().is_locked(),
        "screenLocked": screen::computer_locked(),
        "battery": coffee::battery(),
        "celsius": app.try_state::<Arc<cpu::Monitor>>().and_then(|m| m.celsius()),
        "awake": app.state::<AppCoffee>().0.status().level != coffee::Level::Off,
        "seesScreen": permissions.screen_recording,
        "controls": permissions.accessibility,
        "network": network(),
    })
}

/// Where a wake-up packet for this computer goes once it sleeps.
fn network() -> Vec<Value> {
    if !cfg!(target_os = "macos") {
        return Vec::new();
    }
    let out = Command::new("/sbin/ifconfig").output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    wake_addresses(&out).into_iter().map(|(mac, ip, broadcast)| json!({ "mac": mac, "ip": ip, "broadcast": broadcast })).collect()
}

/// Hardware, own and broadcast address of every `enN` that has an IPv4 address.
fn wake_addresses(ifconfig: &str) -> Vec<(String, String, String)> {
    let mut found = Vec::new();
    let mut mac: Option<String> = None;
    for line in ifconfig.lines() {
        if !line.starts_with(char::is_whitespace) {
            mac = None;
            if !line.starts_with("en") {
                mac = Some(String::new());
            }
            continue;
        }
        let words: Vec<&str> = line.split_whitespace().collect();
        match words.as_slice() {
            ["ether", address, ..] if mac.is_none() => mac = Some(address.to_string()),
            ["inet", ip, .., "broadcast", broadcast] => {
                if let Some(mac) = mac.as_ref().filter(|m| !m.is_empty()) {
                    found.push((mac.clone(), ip.to_string(), broadcast.to_string()));
                }
            }
            _ => {}
        }
    }
    found
}

fn power(act: PowerAct) -> Result<(), String> {
    match act {
        PowerAct::ScreenOn => screen_on(),
        PowerAct::Lock => lock_screen(),
        PowerAct::Sleep => {
            // The answer has to reach the phone first.
            std::thread::spawn(|| {
                std::thread::sleep(Duration::from_millis(1200));
                if let Err(e) = sleep_now() {
                    eprintln!("phone: cannot put the computer to sleep: {e}");
                }
            });
            Ok(())
        }
    }
}

fn start(program: &str, args: &[&str]) -> Result<(), String> {
    let mut child = Command::new(program).args(args).spawn().map_err(|e| format!("{program}: {e}"))?;
    // Reaped in the background: caffeinate lives for two seconds.
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn screen_on() -> Result<(), String> {
    start("/usr/bin/caffeinate", &["-u", "-t", "2"])
}

#[cfg(target_os = "macos")]
fn sleep_now() -> Result<(), String> {
    start("/usr/bin/pmset", &["sleepnow"])
}

/// The same as Control-Command-Q. macOS has no public call for it.
#[cfg(target_os = "macos")]
fn lock_screen() -> Result<(), String> {
    let missing = || tr!("Ten macOS nie pozwala zablokować ekranu.", "This macOS does not let Desk lock the screen.").to_string();
    // SAFETY: both strings are C literals; the framework stays loaded.
    let lock = unsafe {
        let login = libc::dlopen(c"/System/Library/PrivateFrameworks/login.framework/Versions/Current/login".as_ptr(), libc::RTLD_LAZY);
        if login.is_null() {
            return Err(missing());
        }
        libc::dlsym(login, c"SACLockScreenImmediate".as_ptr())
    };
    if lock.is_null() {
        return Err(missing());
    }
    // SAFETY: the function takes nothing and returns an int.
    unsafe { std::mem::transmute::<*mut libc::c_void, extern "C" fn() -> libc::c_int>(lock)() };
    Ok(())
}

#[cfg(windows)]
fn screen_on() -> Result<(), String> {
    Err(tr!("Na Windowsie jeszcze niedostępne.", "Not available on Windows yet.").into())
}

#[cfg(windows)]
fn sleep_now() -> Result<(), String> {
    start("rundll32.exe", &["powrprof.dll,SetSuspendState", "0,1,0"])
}

#[cfg(windows)]
fn lock_screen() -> Result<(), String> {
    start("rundll32.exe", &["user32.dll,LockWorkStation"])
}

#[cfg(target_os = "linux")]
fn screen_on() -> Result<(), String> {
    start("xset", &["dpms", "force", "on"])
}

#[cfg(target_os = "linux")]
fn sleep_now() -> Result<(), String> {
    start("systemctl", &["suspend"])
}

#[cfg(target_os = "linux")]
fn lock_screen() -> Result<(), String> {
    start("loginctl", &["lock-session"])
}

// ---------------------------------------------------------------- sessions ----

#[derive(Clone, Default)]
struct Line {
    rev: String,
    title: String,
    said: String,
}

/// The line of every session, kept until its transcript changes.
static LINES: Mutex<Option<HashMap<String, Line>>> = Mutex::new(None);

fn overview(app: &AppHandle) -> Value {
    let sessions = crate::build_remote_sessions(app);
    let state = app.state::<App>();
    let known = LINES.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default();
    let mut lines = HashMap::new();
    let rows: Vec<Value> = sessions
        .iter()
        .map(|s| {
            let before = known.get(&s.slug);
            let line = state
                .sessions
                .chat_tmux()
                .ok()
                .and_then(|tmux| mirror::conversation(tmux, &state.hooks.state_dir, &s.slug, before.map(|l| l.rev.as_str()), LINE_BYTES).ok())
                .map(|talk| match (talk.past, before) {
                    (None, Some(line)) => line.clone(),
                    (past, _) => {
                        let (turns, ..) = phone::turns(past.unwrap_or_default());
                        let said = turns.iter().rev().flat_map(|t| t.blocks.iter().rev()).find_map(|b| match b {
                            Block::Text { text } => Some(text.clone()),
                            Block::Step { .. } => None,
                        });
                        let asked = turns.iter().rev().find(|t| !t.user.is_empty()).map(|t| t.user.clone());
                        Line {
                            rev: talk.rev,
                            title: phone::title(&talk.title).or(asked).map(|t| phone::one_line(&t, 80)).unwrap_or_default(),
                            said: said.map(|t| phone::one_line(&t, 160)).unwrap_or_default(),
                        }
                    }
                })
                .unwrap_or_default();
            lines.insert(s.slug.clone(), line.clone());
            let mut row = serde_json::to_value(s).unwrap_or_default();
            row["title"] = json!(line.title);
            row["said"] = json!(line.said);
            row
        })
        .collect();
    *LINES.lock().unwrap_or_else(|e| e.into_inner()) = Some(lines);
    json!({ "sessions": rows })
}

fn chat(app: &AppHandle, slug: &str, after: Option<&str>) -> Result<Value, String> {
    let state = app.state::<App>();
    let talk = mirror::conversation(state.sessions.chat_tmux()?, &state.hooks.state_dir, slug, after, CHAT_BYTES)?;
    let session = crate::build_remote_sessions(app).into_iter().find(|s| s.slug == slug);
    let status = session.and_then(|s| s.state);
    let Some(past) = talk.past else {
        return Ok(json!({ "rev": talk.rev, "same": true, "state": status }));
    };
    let (turns, model, effort) = phone::turns(past);
    let layout = crate::layout::load(&state.layout_path);
    Ok(json!({
        "permission": layout.perm_for(&talk.agent),
        "rev": talk.rev,
        "state": status,
        "agent": talk.agent,
        "title": phone::title(&talk.title),
        "found": talk.found,
        "cut": talk.cut,
        "model": model.or(talk.model),
        "effort": effort.or(talk.effort),
        "turns": turns,
    }))
}

fn choices(app: &AppHandle) -> Value {
    let layout = crate::layout::load(&app.state::<App>().layout_path);
    let home = env::home();
    let projects: Vec<Value> = crate::discovery::discover(&crate::discovery::DiscoverOptions {
        claude_projects_dir: home.join(".claude/projects"),
        home: home.clone(),
        max_depth: 3,
        extra: layout.extra_folders.iter().map(PathBuf::from).collect(),
    })
    .into_iter()
    // A conversation held in the home folder or in `/` does not make it a project.
    .filter(|p| !home.starts_with(&p.path))
    .filter(|p|p.worktree_of.is_none() && !layout.hidden_projects.contains(&p.path))
    .take(60)
    .map(|p| json!({ "path": p.path, "name": p.name, "git": p.is_git, "active": p.last_active_ms }))
    .collect();
    let agents: Vec<Value> = agents::list_available(&layout.agents)
        .into_iter()
        .filter(|a| a.installed)
        .map(|a| json!({ "id": a.id, "name": a.name }))
        .collect();
    json!({ "projects": projects, "agents": agents })
}

fn new_session(app: &AppHandle, project: String, agent: String, branch: Option<String>, task: Option<String>) -> Result<Value, String> {
    let known = folders(app);
    if !known.iter().any(|p| p == Path::new(&project)) {
        return Err(tr!("Tego projektu nie ma w Desku.", "Desk does not know this project.").into());
    }
    let layout = crate::layout::load(&app.state::<App>().layout_path);
    if !agents::list_available(&layout.agents).iter().any(|a| a.id == agent && a.installed) {
        return Err(tr!("Tego agenta nie ma na komputerze.", "This agent is not on the computer.").into());
    }
    let path = match branch.filter(|b| !b.trim().is_empty()) {
        Some(branch) => {
            let workflows = app.state::<orchestrator::AppOrchestrator>().0.workflows_snapshot();
            orchestrator::create_worktree_for_branch_with_allowlist(&project, branch.trim(), None, &workflows, &known)?.path
        }
        None => project,
    };
    let task = task.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    // These two take the first message as an argument, so it cannot get lost while they start.
    let (extra, later) = match (agent.as_str(), task) {
        ("claude" | "codex", Some(t)) if !t.starts_with('-') => (vec![t], None),
        (_, t) => (Vec::new(), t),
    };
    let instance = chat_mcp::next_instance(app, &path, &agent);
    let slug = crate::open_session_selected(
        app, path.clone(), agent, instance, None, None, false, None, 0, crate::tiles::View::Chat, None, None, &extra, lock::Permit::Unlocked,
    )?;
    if let Some(text) = later {
        let (app, slug) = (app.clone(), slug.clone());
        std::thread::spawn(move || {
            // The agent draws its prompt some time after its process starts.
            for _ in 0..20 {
                std::thread::sleep(Duration::from_millis(1500));
                if app.state::<lock::Lock>().is_locked() || app.state::<App>().sessions.paste_text(&slug, &text).is_ok() {
                    return;
                }
            }
        });
    }
    let _ = chat_mcp::focus_session(app, &slug, &path, "", "");
    Ok(json!({ "slug": slug }))
}

// ------------------------------------------------------------ bots, usage ----

fn bots(app: &AppHandle) -> Value {
    let engine = &app.state::<automations::AppAutomations>().0;
    let bots: Vec<Value> = engine
        .list()
        .into_iter()
        .map(|bot| {
            let last = engine.runs(&bot.id).into_iter().next();
            json!({
                "id": bot.id,
                "name": bot.spec.name,
                "avatar": bot.spec.avatar,
                "agent": bot.spec.agent,
                "last": last.map(|r| json!({
                    "status": r.status, "started": r.started_ms, "ended": r.ended_ms, "summary": phone::one_line(&r.summary, 300),
                })),
            })
        })
        .collect();
    json!({ "bots": bots })
}

fn usage(app: &AppHandle) -> Value {
    let (support, home) = (env::support_dir(), env::home());
    let named = accounts::list(&support, &home);
    let agents: Vec<String> = ["claude", "codex", "gemini", "agy"].map(String::from).into();
    let rows: Vec<Value> = accounts::usage(&support, &home, &app.state::<App>().hooks.state_dir, &agents)
        .into_iter()
        .map(|u| {
            let name = named.iter().find(|a| a.id == u.account_id && a.agent == u.agent).map(|a| a.name.clone());
            json!({ "agent": u.agent, "account": u.account_id, "name": name, "windows": u.windows })
        })
        .collect();
    json!({ "accounts": rows })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_real_network_cards_can_be_woken() {
        let out = "lo0: flags=8049<UP> mtu 16384\n\tinet 127.0.0.1 netmask 0xff000000\n\
                   en0: flags=8863<UP> mtu 1500\n\tether aa:bb:cc:dd:ee:ff\n\tinet 192.168.1.20 netmask 0xffffff00 broadcast 192.168.1.255\n\
                   en5: flags=8863<UP> mtu 1500\n\tether 11:22:33:44:55:66\n\
                   bridge0: flags=8863<UP> mtu 1500\n\tether 22:22:22:22:22:22\n\tinet 10.0.0.1 netmask 0xffffff00 broadcast 10.0.0.255\n";
        assert_eq!(wake_addresses(out), [("aa:bb:cc:dd:ee:ff".into(), "192.168.1.20".into(), "192.168.1.255".into())]);
    }
}
