//! Carries out what a paired phone asked for (`phone.rs`), through the same code as the window.
//! `remote.rs` has already checked the right, Desk's lock and that the phone is still paired.

use crate::delegation::{Rate, Talk};
use crate::phone::{self, Action, Block, PowerAct};
use crate::router::Size;
use crate::{App, AppCoffee, accounts, agents, artifacts, chat_mcp, coffee, cpu, env, lock, mirror, orchestrator, phone_window, remote, screen};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;

/// How much of a conversation the phone gets, and how much is read for one line in the list.
const CHAT_BYTES: u64 = 6 * 1024 * 1024;
const LINE_BYTES: u64 = 256 * 1024;

/// How long the phone waits for the window of Desk. A reading that comes late is not worth more:
/// the terminal answers instead.
const READ: Duration = Duration::from_secs(4);
const WRITE: Duration = Duration::from_secs(20);

/// `node`: the phone that asks.
pub(crate) fn run(app: &AppHandle, node: &str, action: Action) -> Result<Value, String> {
    if let Action::Say { files, .. } | Action::NewTalk { files, .. } = &action {
        // Only what this phone sent: the message must not point the agent at any other file.
        let sent = uploads();
        if files.iter().any(|f| !Path::new(f).starts_with(&sent) || f.contains("..")) {
            return Err("not a file from this phone".into());
        }
    }
    if let Action::Chat { slug, after, have } = &action {
        let mut read = if action.in_window() { phone_window::ask(app, &json!(action), WRITE)? } else { chat(app, slug, after.as_deref(), false)? };
        phone::only_new(&mut read, have.as_ref());
        return Ok(read);
    }
    if let Action::Answer { request, allow: true, answers, .. } = &action {
        crate::brake::consent::from_phone(request, answers);
    }
    if action.in_window() {
        return Ok(phone_window::ask(app, &with_pictures(&action)?, WRITE)?);
    }
    match action {
        Action::Computer => Ok(computer(app)),
        Action::Overview => Ok(overview(app)),
        Action::Say { .. } | Action::Interrupt { .. } => {
            // A tile that shows the chat has a conversation of its own, apart from its terminal: the phone writes
            // where the owner looks. No answer is an error, never a second delivery to the terminal.
            let answer = phone_window::ask(app, &with_pictures(&action)?, WRITE)?;
            if !answer.is_null() {
                return Ok(answer);
            }
            match &action {
                Action::Say { slug, text, files, .. } => mirror::say(&app.state::<App>(), slug, &mirror::compose(text, files))?,
                Action::Interrupt { slug } => app.state::<App>().sessions.chat_tmux()?.send_key(slug, "Escape")?,
                _ => {}
            }
            done()
        }
        Action::Step { ref slug, turn, ref id } => {
            // As `chat`: the window has it, or the terminal.
            if let Some(found) = in_window(phone_window::ask(app, &json!(action), READ), false)? {
                return Ok(found);
            }
            let state = app.state::<App>();
            let talk = mirror::conversation(state.sessions.chat_tmux()?, &state.hooks.state_dir, slug, None, CHAT_BYTES)?;
            Ok(phone::output(&talk.past.unwrap_or_default(), turn, id))
        }
        Action::Picture { slug, path, width, offset } => {
            let place = in_session(&path, &slug, &crate::build_remote_sessions(app)).ok_or_else(phone::picture::missing)?;
            let mut open = folders(app);
            // What the phone itself sent.
            open.push(uploads());
            let real = phone::allowed_path(&place, &open, &env::home()).map_err(|_| phone::picture::missing())?;
            phone::picture::piece(&real, width, offset)
        }
        Action::Key { slug, key } => {
            app.state::<App>().sessions.chat_tmux()?.send_key(&slug, &key)?;
            done()
        }
        Action::CloseSession { slug } => {
            crate::unlocked(&app.state::<crate::lock::Lock>())?;
            crate::close_outside_window(app, &slug)?;
            done()
        }
        Action::Choices => Ok(choices(app)),
        Action::NewSession { project, agent, branch, task, account } => new_session(app, project, agent, branch, task, account),
        Action::RunBot { id } => {
            crate::automations_run_now(app.clone(), app.state(), app.state(), id)?;
            done()
        }
        Action::Usage => Ok(usage(app)),
        Action::Inbox { act } => {
            if let Some(act) = act {
                crate::inbox::act(app, act, "phone")?;
            }
            Ok(crate::inbox::for_phone(app))
        }
        Action::Mockups => artifacts::phone::list(app),
        Action::Mockup { id, version, offset } => artifacts::phone::piece(app, &id, version, offset),
        Action::DecideMockup { id, version, verdict, note } => {
            crate::unlocked(&app.state::<lock::Lock>())?;
            artifacts::phone::decide(app, &id, version, verdict, &note)?;
            done()
        }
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
        Action::Evening { act } => crate::evening::from_phone(app, act, node),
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
        // The rest went to the window.
        _ => Err("not a valid request".into()),
    }
}

/// The action as the page gets it: with the bytes of the pictures, which the page itself may not read.
fn with_pictures(action: &Action) -> Result<Value, String> {
    let mut ask = json!(action);
    if let Action::Say { files, .. } | Action::NewTalk { files, .. } = action {
        let picked = files.iter().map(|f| crate::chat::picked_attachment(Path::new(""), f.into())).collect::<Result<Vec<_>, _>>()?;
        ask["files"] = json!(picked);
    }
    Ok(ask)
}

fn done() -> Result<Value, String> {
    Ok(json!({}))
}

fn uploads() -> PathBuf {
    env::support_dir().join("phone-files")
}

/// The place that an answer names; a short one begins in the folder of its session. Whether the phone may read it is
/// decided later, for the result.
fn in_session(path: &str, slug: &str, sessions: &[crate::remote::RemoteSession]) -> Option<String> {
    if Path::new(path).is_absolute() {
        return Some(path.into());
    }
    let folder = &sessions.iter().find(|s| s.slug == slug)?.path;
    Path::new(folder).join(path).into_os_string().into_string().ok()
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
        "evening": crate::evening::for_phone(app),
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
                            _ => None,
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
    let window = asked_window(app);
    let mut out = json!({ "sessions": as_in_window(rows, &window["sessions"]), "accounts": true });
    for key in ["owner", "places", "permission"] {
        if !window[key].is_null() { out[key] = window[key].clone(); }
    }
    out
}

/// The rows of `sessions` that the window shows; null: it did not answer.
fn window_rows(app: &AppHandle) -> Value {
    phone_window::ask(app, &json!(Action::Overview), READ).unwrap_or_default()["sessions"].take()
}

/// The list as the window shows it. A window that does not answer is not asked again for a while: the list is read
/// every few seconds and would each time wait for nothing.
fn asked_window(app: &AppHandle) -> Value {
    static QUIET: Mutex<Option<Instant>> = Mutex::new(None);
    let quiet = || QUIET.lock().unwrap_or_else(|e| e.into_inner());
    if quiet().is_some_and(|since| since.elapsed() < Duration::from_secs(20)) {
        return Value::Null;
    }
    let answer = phone_window::ask(app, &json!(Action::Overview), READ);
    *quiet() = matches!(answer, Err(phone_window::Miss::Silent)).then(Instant::now);
    answer.unwrap_or_default()
}

/// Whether a new session of this agent shows a chat. `delegated`: another session opens it, in the background.
pub(crate) fn starts_in_chat(app: &AppHandle, agent: &str, delegated: bool) -> Result<bool, phone_window::Miss> {
    let time = if delegated { WRITE } else { READ };
    phone_window::ask(app, &json!({ "kind": "startsInChat", "agent": agent, "delegated": delegated }), time).map(|v| v == json!(true))
}

/// The first message of a session just opened, in its chat. `effort`: asked for, a model without it is an error.
/// `usual_effort`: used as far as the model has it. `reason`: why Desk chose the model, when it did.
pub(crate) fn begin(app: &AppHandle, slug: &str, text: &str, model: Option<&str>, effort: Option<&str>, usual_effort: Option<&str>, reason: Option<&str>) -> Result<(), phone_window::Miss> {
    let ask = json!({ "kind": "begin", "slug": slug, "text": text, "model": model, "effort": effort, "usualEffort": usual_effort, "reason": reason });
    phone_window::ask(app, &ask, WRITE).map(drop)
}

/// Waits until the window has this session on its list. An error says that it does not show it.
pub(crate) fn shown(app: &AppHandle, slug: &str) -> Result<(), String> {
    phone_window::ask(app, &json!({ "kind": "shown", "slug": slug }), WRITE).map(drop).map_err(Into::into)
}

/// Agent and account that the chat of a tile works with. `None`: the tile shows its terminal, or nobody answered.
pub(crate) fn chat_agent(app: &AppHandle, slug: &str) -> Option<(String, Option<String>)> {
    let answer = phone_window::ask(app, &json!({ "kind": "account", "slug": slug }), READ).ok()?;
    Some((answer["agent"].as_str()?.into(), answer["account"].as_str().map(Into::into)))
}

/// What the window knows of a model for new work. An empty `model` lets it take the one that suits the size.
pub(crate) fn rate(app: &AppHandle, agent: &str, model: &str, effort: &str, size: Size) -> Option<Rate> {
    let ask = json!({ "kind": "rate", "agent": agent, "model": model, "effort": effort, "size": size });
    serde_json::from_value(phone_window::ask(app, &ask, WRITE).ok()?).ok()
}

/// The chat of a session before a further task. `model`: what the rules of Auto would take for it.
pub(crate) fn fit(app: &AppHandle, slug: &str, size: Size, model: &str) -> Option<Talk> {
    serde_json::from_value(phone_window::ask(app, &json!({ "kind": "fit", "slug": slug, "size": size, "model": model }), WRITE).ok()?).ok()
}

/// A further message for a session that is open already: where its tile works. Returns its place among what waits for
/// the agent, 0 when the agent has it.
pub(crate) fn assign(app: &AppHandle, slug: &str, text: &str) -> Result<usize, String> {
    use phone_window::Miss;
    match phone_window::ask(app, &json!({ "kind": "assign", "slug": slug, "text": text }), WRITE) {
        Ok(Value::Null) => {
            // An agent that works in a terminal keeps what is typed until it is free.
            let works = crate::build_remote_sessions(app).iter().any(|s| s.slug == slug && s.state.as_deref() == Some("working"));
            match crate::flow::host::send(app, None, slug, text) {
                Ok(()) => Ok(usize::from(works)),
                Err(e) if e == crate::flow::run::BUSY => Err(format!("nothing was sent: session {slug} works in its terminal, which now shows a question or a text that somebody is writing. Try again later")),
                Err(e) => Err(format!("nothing was sent to session {slug}: {e}")),
            }
        }
        Ok(answer) => Ok(answer["waiting"].as_u64().unwrap_or_default() as usize),
        // The chat may have it: a second delivery would do the work twice.
        Err(Miss::Silent) => Err(format!("Desk's window did not confirm that session {slug} got the task; check it with read_conversation before you send it again")),
        Err(Miss::Failed(why)) => Err(format!("the task did not reach session {slug}: {why}")),
    }
}

/// The owner's decision about a mockup, or the failed tests of a branch (`ci_return`), for the queue of a conversation
/// or for its terminal. `key`: the window
/// takes one message only once. The error says whether it may have got there without a confirmation.
pub(crate) fn tell_decision(app: &AppHandle, slug: &str, text: &str, key: &str) -> Result<(), bool> {
    use phone_window::Miss;
    match phone_window::ask(app, &json!({ "kind": "decision", "slug": slug, "text": text, "key": key }), WRITE) {
        Ok(Value::Null) if slug.contains(':') => Err(false),
        Ok(Value::Null) => crate::flow::host::send(app, None, slug, text).map_err(|_| false),
        Ok(_) => Ok(()),
        Err(Miss::Silent) => Err(true),
        Err(Miss::Failed(_)) => Err(false),
    }
}

/// The hooks know only what happens in the terminal; a tile that shows a chat works there.
pub(crate) fn with_chat_states(app: &AppHandle, sessions: Vec<crate::remote::RemoteSession>) -> Vec<crate::remote::RemoteSession> {
    chat_states(sessions, &window_rows(app))
}

/// The sessions for an agent: with the model and effort of their chats, and with what went wrong in them.
pub(crate) fn sessions_for_agents(app: &AppHandle, sessions: Vec<crate::remote::RemoteSession>) -> Value {
    with_chats(sessions, &window_rows(app))
}

fn with_chats(sessions: Vec<crate::remote::RemoteSession>, window: &Value) -> Value {
    let rows = chat_states(sessions, window).into_iter().map(|session| {
        let mut row = json!(session);
        if let Some(chat) = window.as_array().into_iter().flatten().find(|r| r["slug"] == session.slug.as_str()) {
            // The person may have changed the agent of the chat, and the model belongs to that one.
            for key in ["agent", "model", "effort", "error", "why"] {
                if chat[key].as_str().is_some_and(|text| !text.is_empty()) { row[key] = chat[key].clone(); }
            }
            if row["state"] == "idle" && row["error"].is_string() { row["state"] = "error".into(); }
        }
        row
    });
    rows.collect()
}

/// Another model or effort for the chat of a session. Returns `{ model, effort, applies }`.
pub(crate) fn tune(app: &AppHandle, slug: &str, model: Option<&str>, effort: Option<&str>) -> Result<Value, String> {
    phone_window::ask(app, &json!({ "kind": "tune", "slug": slug, "model": model, "effort": effort }), WRITE).map_err(Into::into)
}

fn chat_states(mut sessions:Vec<crate::remote::RemoteSession>, window: &Value) -> Vec<crate::remote::RemoteSession> {
    if window.is_null() {
        // A terminal at rest says nothing about the chat in its tile, which may be at work: better no state than a wrong one.
        for session in &mut sessions {
            session.state.take_if(|state| state == "idle");
        }
    }
    for row in window.as_array().into_iter().flatten() {
        if let (Some(state), Some(session)) = (row["state"].as_str(), sessions.iter_mut().find(|s| row["slug"] == s.slug.as_str())) {
            session.state = Some(state.into());
        }
    }
    sessions
}

/// `window`: `[{ slug, ... }]` in the order of the desktop. Its fields go over those from the terminal.
/// Sessions that it does not list stay, at the end.
fn as_in_window(mut rows: Vec<Value>, window: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    for shown in window.as_array().into_iter().flatten().filter_map(Value::as_object) {
        let Some(at) = rows.iter().position(|r| Some(&r["slug"]) == shown.get("slug")) else { continue };
        let mut row = rows.remove(at);
        for (key, value) in shown {
            row[key.as_str()] = value.clone();
        }
        out.push(row);
    }
    out.extend(rows);
    out
}

/// A conversation as the window has it; `None`: it goes on in the terminal. A window that does not answer leaves that
/// open. The phone then gets what the terminal has, `sure` asks for an error instead of an answer that may be wrong.
fn in_window(answer: Result<Value, phone_window::Miss>, sure: bool) -> Result<Option<Value>, String> {
    match answer {
        Ok(chat @ Value::Object(_)) => Ok(Some(chat)),
        Err(miss) if sure => Err(miss.into()),
        _ => Ok(None),
    }
}

fn chat(app: &AppHandle, slug: &str, after: Option<&str>, sure: bool) -> Result<Value, String> {
    let ask = json!(Action::Chat { slug: slug.into(), after: after.map(Into::into), have: None });
    if let Some(chat) = in_window(phone_window::ask(app, &ask, if sure { WRITE } else { READ }), sure)? {
        return Ok(chat);
    }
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
        "can": ["picture"],
    }))
}

/// Every conversation in Desk, for the agents that work in it (`mcp.rs`). The ids are those of a phone.
pub(crate) fn conversations(app: &AppHandle) -> Result<Value, String> {
    let sessions = overview(app);
    let talks = phone_window::ask(app, &json!(Action::Talks), WRITE)?;
    let bots = phone_window::ask(app, &json!(Action::Bots), WRITE)?;
    Ok(listed(&sessions, &talks, &bots))
}

fn listed(sessions: &Value, talks: &Value, bots: &Value) -> Value {
    let rows = |from: &Value, kind: &str, id: &dyn Fn(&Value) -> String| -> Vec<Value> {
        from.as_array().into_iter().flatten().map(|row| {
            let title = if row["title"].is_string() { &row["title"] } else { &row["name"] };
            let mut out = json!({ "id": id(row), "kind": kind, "title": title });
            for key in ["agent", "state", "said", "branch"] {
                if row[key].as_str().is_some_and(|text| !text.is_empty()) { out[key] = row[key].clone(); }
            }
            let project = row["project"].as_str().or_else(|| row["project"]["name"].as_str()).filter(|name| !name.is_empty());
            if let Some(name) = project { out["project"] = name.into(); }
            out
        }).collect()
    };
    let text = |row: &Value, key: &str| row[key].as_str().unwrap_or_default().to_string();
    let mut out = rows(&sessions["sessions"], "session", &|row| text(row, "slug"));
    out.extend(rows(&talks["talks"], "talk", &|row| text(row, "id")));
    out.extend(rows(&bots["bots"], "bot", &|row| format!("bot:{}", text(row, "id"))));
    if bots["bots"].as_array().is_some_and(|all| !all.is_empty()) {
        out.push(json!({ "id": "team:", "kind": "team", "title": tr!("Kanał zespołu", "Team channel") }));
    }
    if bots["dot"]["connected"] == true {
        out.push(json!({ "id": format!("dot:{}", text(&bots["dot"], "id")), "kind": "dot", "title": bots["dot"]["name"] }));
    }
    out.into()
}

pub(crate) fn conversation(app: &AppHandle, id: &str) -> Result<Value, String> {
    let ask = Action::Chat { slug: id.into(), after: None, have: None };
    ask.check()?;
    if ["talk:", "bot:", "team:", "dot:"].iter().any(|kind| id.starts_with(kind)) {
        // Only the window has these.
        return match phone_window::ask(app, &json!(ask), WRITE)? {
            chat @ Value::Object(_) => Ok(chat),
            _ => Err("There is no such conversation".into()),
        };
    }
    chat(app, id, None, true)
}

/// The Claude account that a new session of this project starts with, as `currentClaudeAccount` of the window.
fn project_account(layout: &crate::layout::Layout, accounts: &[accounts::Account], path: &str) -> String {
    let claude = || accounts.iter().filter(|a| a.agent == "claude");
    layout.project_accounts.get(path).filter(|id| claude().any(|a| &a.id == *id)).cloned()
        .or_else(|| claude().find(|a| a.is_default).or_else(|| claude().next()).map(|a| a.id.clone()))
        .unwrap_or_else(|| "claude-default".into())
}

fn choices(app: &AppHandle) -> Value {
    let layout = crate::layout::load(&app.state::<App>().layout_path);
    let home = env::home();
    let accounts = accounts::list(&env::support_dir(), &home);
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
    .map(|p| {
        let account = project_account(&layout, &accounts, &p.path);
        json!({ "path": p.path, "name": p.name, "git": p.is_git, "active": p.last_active_ms, "account": account })
    })
    .collect();
    let agents: Vec<Value> = agents::list_available(&layout.agents)
        .into_iter()
        .filter(|a| a.installed)
        .map(|a| json!({ "id": a.id, "name": a.name }))
        .collect();
    json!({ "projects": projects, "agents": agents })
}

fn new_session(app: &AppHandle, project: String, agent: String, branch: Option<String>, task: Option<String>, account: Option<String>) -> Result<Value, String> {
    let known = folders(app);
    if !known.iter().any(|p| p == Path::new(&project)) {
        return Err(tr!("Tego projektu nie ma w Desku.", "Desk does not know this project.").into());
    }
    let layout = crate::layout::load(&app.state::<App>().layout_path);
    if !agents::list_available(&layout.agents).iter().any(|a| a.id == agent && a.installed) {
        return Err(tr!("Tego agenta nie ma na komputerze.", "This agent is not on the computer.").into());
    }
    // Only Claude has accounts to choose. The choice becomes the project's, before anything opens: a session that
    // waits for its disk starts with it too.
    let account = account.filter(|_| agent == "claude");
    if let Some(account) = &account {
        phone_window::ask(app, &json!({ "kind": "keepAccount", "path": project, "account": account }), WRITE)?;
    }
    let path = match branch.filter(|b| !b.trim().is_empty()) {
        Some(branch) => {
            let workflows = app.state::<orchestrator::AppOrchestrator>().0.workflows_snapshot();
            let made = orchestrator::create_worktree_for_branch_with_allowlist(&project, branch.trim(), None, &workflows, &known);
            match made {
                // The session opens by itself, with its task, once the disk is there.
                Err(e) if crate::worktree_disk::is_away(&e) => {
                    crate::worktree_disk::commands::queue_session(&project, branch.trim(), None, &agent, task)?;
                    return Err(e);
                }
                made => made?.path,
            }
        }
        None => project,
    };
    start_in(app, path, agent, task, account)
}

/// Opens a session in this folder and gives it the task, in its chat or its terminal.
pub(crate) fn start_in(app: &AppHandle, path: String, agent: String, task: Option<String>, account: Option<String>) -> Result<Value, String> {
    let task = task.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    // An agent whose tile opens as a chat gets the task in that chat. A window that does not answer cannot give it one.
    let (for_chat, task) = if starts_in_chat(app, &agent, false).unwrap_or_default() { (task, None) } else { (None, task) };
    // These two take the first message as an argument, so it cannot get lost while they start.
    let (extra, later) = match (agent.as_str(), task) {
        ("claude" | "codex", Some(t)) if !t.starts_with('-') => (vec![t], None),
        (_, t) => (Vec::new(), t),
    };
    let instance = chat_mcp::next_instance(app, &path, &agent);
    let slug = crate::open_session_selected(
        app, path.clone(), agent, instance, None, None, false, account, 0, crate::tiles::View::Chat, None, None, &extra, lock::Permit::Unlocked,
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
    if let Some(text) = for_chat {
        begin(app, &slug, &text, None, None, None, None).map_err(|miss| {
            let why = String::from(miss);
            format!("{} {why}", tr!("Sesja jest otwarta, ale zadanie do niej nie doszło:", "The session is open, but the task did not reach it:"))
        })?;
    }
    Ok(json!({ "slug": slug }))
}

// ------------------------------------------------------------------ usage ----

fn usage(app: &AppHandle) -> Value {
    usage_in(&env::support_dir(), &env::home(), &app.state::<App>().hooks.state_dir)
}

/// The accounts and readings of the screen "Accounts and limits", also of an account without a reading.
fn usage_in(support: &Path, home: &Path, state_dir: &Path) -> Value {
    let agents: Vec<String> = accounts::AGENTS.map(String::from).into();
    let mut reports = accounts::report(support, home, state_dir, &agents);
    let rows: Vec<Value> = accounts::list(support, home)
        .into_iter()
        .map(|a| {
            let read = reports.iter().position(|r| r.usage.account_id == a.id && r.usage.agent == a.agent).map(|i| reports.swap_remove(i));
            let all = read.as_ref().map_or(&[][..], |r| &r.usage.windows);
            // `windows` is all that an older phone reads, and it names no groups of models.
            let mut row = json!({ "agent": a.agent, "account": a.id, "name": a.name, "windows": crate::usage::deciding(all), "all": all });
            if a.api_provider.is_some() {
                row["api"] = json!(true);
            }
            if let Some(at) = read.as_ref().and_then(|r| r.checked_at) {
                row["checkedAt"] = json!(at);
            }
            if let Some(problem) = read.as_ref().and_then(|r| r.problem) {
                row["problem"] = json!(problem);
            }
            row
        })
        .collect();
    json!({ "accounts": rows })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_phone_gets_every_account_and_every_limit_of_the_accounts_screen() {
        use crate::usage::fake;
        let t = tempfile::tempdir().unwrap();
        let (support, home, state) = (t.path().join("s"), t.path().join("h"), t.path().join("state"));
        std::fs::create_dir_all(&support).unwrap();
        fake::login(&home.join(".claude"));
        let week = fake::clock() + 4 * 86_400;
        fake::answer(Some(json!({
            "five_hour": {"utilization": 3.0, "resets_at": fake::iso(week - 80 * 3600)},
            "seven_day": {"utilization": 54.0, "resets_at": fake::iso(week)},
            "limits": [{"kind": "weekly_scoped", "percent": 95, "resets_at": fake::iso(week), "scope": {"model": {"display_name": "Fable"}}}],
        })));
        let bucket = |window: &str, left: f64| json!({"window": window, "remaining_fraction": left, "reset_time": fake::iso(week)});
        fake::AGY.set(Some(json!({"command": {"data": {"groups": [
            {"name": "Gemini Models", "buckets": [bucket("5h", 0.4), bucket("weekly", 0.3)]},
            {"name": "Claude and GPT models", "buckets": [bucket("5h", 1.0), bucket("weekly", 1.0)]},
        ]}}})));
        let got = usage_in(&support, &home, &state);
        let row = |id: &str| got["accounts"].as_array().unwrap().iter().find(|r| r["account"] == id).unwrap_or_else(|| panic!("no {id} in {got}")).clone();
        let windows = |r: &Value, key: &str| r[key].as_array().unwrap().iter()
            .map(|w| format!("{} {} {}", w["group"].as_str().unwrap_or("-"), w["label"].as_str().unwrap(), w["usedPercent"].as_f64().unwrap().round()))
            .collect::<Vec<_>>();

        let ids: Vec<&str> = got["accounts"].as_array().unwrap().iter().map(|r| r["account"].as_str().unwrap()).collect();
        assert_eq!(ids, accounts::list(&support, &home).iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), "the accounts and the order of the screen");

        let claude = row("claude-default");
        assert_eq!(windows(&claude, "all"), ["- 5h 3", "- 7d 54", "Fable 7d 95"]);
        assert_eq!(windows(&claude, "windows"), ["- 5h 3", "- 7d 54"], "what an older phone shows and counts with");
        assert!(claude["checkedAt"].is_u64() && claude.get("problem").is_none());

        let agy = row("agy-default");
        assert_eq!(windows(&agy, "all"), ["Gemini 5h 60", "Gemini 7d 70", "Claude and GPT 5h 0", "Claude and GPT 7d 0"]);
        assert_eq!(windows(&agy, "windows"), ["Claude and GPT 5h 0", "Claude and GPT 7d 0"]);

        let codex = row("codex-default");
        assert_eq!((codex["problem"].as_str(), windows(&codex, "all").len(), windows(&codex, "windows").len()), (Some("noReading"), 0, 0));
    }

    #[test]
    fn the_list_follows_the_window_and_loses_no_session() {
        let rows = vec![json!({ "slug": "a", "said": "terminal", "path": "/a" }), json!({ "slug": "b" }), json!({ "slug": "c" })];
        let window = json!([{ "slug": "c" }, { "slug": "gone" }, { "slug": "a", "said": "chat" }]);
        let list = as_in_window(rows.clone(), &window);
        assert_eq!(list, [json!({ "slug": "c" }), json!({ "slug": "a", "said": "chat", "path": "/a" }), json!({ "slug": "b" })]);
        assert_eq!(as_in_window(rows.clone(), &Value::Null), rows);
    }

    #[test]
    fn a_session_has_the_state_of_the_chat_that_it_shows() {
        let session = |slug: &str| crate::remote::RemoteSession {
            slug: slug.into(), path: "/a".into(), agent: "claude".into(), instance: 1, state: Some("idle".into()), branch: None, last_active_ts: None,
        };
        let window = json!([{ "slug": "chat", "state": "working" }, { "slug": "term" }, { "slug": "gone", "state": "working" }]);
        let states = |window: &Value| chat_states(vec![session("term"), session("chat")], window).into_iter().map(|s| s.state.unwrap()).collect::<Vec<_>>();
        assert_eq!(states(&window), ["idle", "working"]);
        assert_eq!(states(&json!([])), ["idle", "idle"]);
    }

    #[test]
    fn a_short_place_begins_in_the_folder_of_its_session() {
        let sessions = [crate::remote::RemoteSession {
            slug: "a".into(), path: "/p/shop".into(), agent: "claude".into(), instance: 1, state: None, branch: None, last_active_ts: None,
        }];
        assert_eq!(in_session("shots/a.png", "a", &sessions).map(PathBuf::from), Some(Path::new("/p/shop").join("shots/a.png")));
        // A conversation without a terminal has no folder here.
        assert_eq!(in_session("shots/a.png", "talk:1", &sessions), None);
        #[cfg(unix)]
        assert_eq!(in_session("/tmp/a.png", "talk:1", &sessions).as_deref(), Some("/tmp/a.png"));
    }

    #[test]
    fn an_agent_sees_the_model_the_effort_and_the_failure_of_a_session() {
        let session = |slug: &str| crate::remote::RemoteSession {
            slug: slug.into(), path: "/a".into(), agent: "claude".into(), instance: 1, state: Some("idle".into()), branch: None, last_active_ts: None,
        };
        let window = json!([
            { "slug": "limit", "state": "idle", "agent": "codex", "model": "gpt-x", "effort": "low", "error": "usage limit" },
            { "slug": "again", "state": "working", "agent": "claude", "model": "opus", "effort": null, "error": "usage limit" },
        ]);
        let list = with_chats(vec![session("limit"), session("again"), session("term")], &window);
        let seen = |i: usize| ["agent", "model", "effort", "state", "error"].map(|key| list[i][key].as_str().unwrap_or("-").to_string());
        assert_eq!(seen(0), ["codex", "gpt-x", "low", "error", "usage limit"]);
        assert_eq!(seen(1), ["claude", "opus", "-", "working", "usage limit"]);
        assert_eq!(seen(2), ["claude", "-", "-", "idle", "-"]);
    }

    #[test]
    fn a_silent_window_does_not_make_a_working_chat_look_idle() {
        let session = |slug: &str, state: &str| crate::remote::RemoteSession {
            slug: slug.into(), path: "/a".into(), agent: "claude".into(), instance: 1, state: Some(state.into()), branch: None, last_active_ts: None,
        };
        let states = chat_states(vec![session("a", "idle"), session("b", "working"), session("c", "waiting")], &Value::Null).into_iter().map(|s| s.state);
        assert_eq!(states.collect::<Vec<_>>(), [None, Some("working".to_string()), Some("waiting".to_string())]);
        // The same for reading: what the terminal has is an answer only when the window says that the tile shows it.
        assert_eq!(in_window(Ok(json!({ "turns": [] })), true), Ok(Some(json!({ "turns": [] }))));
        assert_eq!(in_window(Ok(Value::Null), true), Ok(None));
        assert!(in_window(Err(phone_window::Miss::Silent), true).is_err());
        assert_eq!(in_window(Err(phone_window::Miss::Silent), false), Ok(None));
    }

    #[test]
    fn every_kind_of_conversation_is_on_the_list_of_an_agent() {
        let sessions = json!({ "sessions": [{ "slug": "s1", "title": "VAT", "agent": "claude", "state": "idle", "said": "", "project": { "name": "shop", "path": "/p/shop" } }] });
        let talks = json!({ "talks": [{ "id": "talk:t1", "title": "Pomysły", "agent": "codex", "project": "" }] });
        let bots = json!({ "bots": [{ "id": "b1", "name": "Poranek" }], "dot": { "id": "d1", "name": "Dot", "connected": true } });
        let list = listed(&sessions, &talks, &bots);
        let ids: Vec<&str> = list.as_array().unwrap().iter().filter_map(|row| row["id"].as_str()).collect();
        assert_eq!(ids, ["s1", "talk:t1", "bot:b1", "team:", "dot:d1"]);
        assert_eq!(list[0], json!({ "id": "s1", "kind": "session", "title": "VAT", "agent": "claude", "state": "idle", "project": "shop" }));
        assert_eq!(list[2]["title"], "Poranek");
        assert_eq!(listed(&Value::Null, &Value::Null, &Value::Null), json!([]));
    }

    #[test]
    fn only_real_network_cards_can_be_woken() {
        let out = "lo0: flags=8049<UP> mtu 16384\n\tinet 127.0.0.1 netmask 0xff000000\n\
                   en0: flags=8863<UP> mtu 1500\n\tether aa:bb:cc:dd:ee:ff\n\tinet 192.168.1.20 netmask 0xffffff00 broadcast 192.168.1.255\n\
                   en5: flags=8863<UP> mtu 1500\n\tether 11:22:33:44:55:66\n\
                   bridge0: flags=8863<UP> mtu 1500\n\tether 22:22:22:22:22:22\n\tinet 10.0.0.1 netmask 0xffffff00 broadcast 10.0.0.255\n";
        assert_eq!(wake_addresses(out), [("aa:bb:cc:dd:ee:ff".into(), "192.168.1.20".into(), "192.168.1.255".into())]);
    }
}
