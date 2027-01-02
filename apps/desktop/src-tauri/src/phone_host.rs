//! Carries out what a paired phone asked for (`phone.rs`), through the same code as the window.
//! `remote.rs` has already checked the right, Desk's lock and that the phone is still paired.

use crate::delegation::{Rate, Talk};
use crate::phone::{self, Action, Block, PowerAct};
use crate::router::Size;
use crate::{App, AppCoffee, accounts, agents, artifacts, chat_mcp, coffee, cpu, env, lock, mirror, orchestrator, phone_window, remote, screen};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;

/// How much of a conversation the phone gets, and how much is read for one line in the list.
const CHAT_BYTES: u64 = 6 * 1024 * 1024;
const LINE_BYTES: u64 = 256 * 1024;

/// How long the phone waits for the window of Desk. A reading that comes late is not worth more:
/// the terminal answers instead.
const READ: Duration = Duration::from_secs(4);
const WRITE: Duration = Duration::from_secs(20);

fn message_dedup() -> &'static Mutex<phone::MessageDedup> {
    static DEDUP: OnceLock<Mutex<phone::MessageDedup>> = OnceLock::new();
    DEDUP.get_or_init(|| Mutex::new(phone::MessageDedup::open(env::support_dir().join("phone-dedup.json"))))
}

/// `node`: the phone that asks.
pub(crate) fn run(app: &AppHandle, node: &str, action: Action) -> Result<Value, String> {
    let dedup_id = match &action {
        Action::Say { client_message_id: Some(id), .. } => Some(id.clone()),
        _ => None,
    };
    if let Some(ref id) = dedup_id {
        match message_dedup().lock().unwrap().begin(node, id, remote::now()) {
            phone::DedupBegin::Done(cached) => return Ok(cached),
            phone::DedupBegin::InFlight => return Err("this message is already being sent".into()),
            phone::DedupBegin::Proceed => {}
        }
    }
    let result = run_inner(app, node, action);
    if let Some(ref id) = dedup_id {
        let mut dedup = message_dedup().lock().unwrap();
        match &result {
            Ok(val) => dedup.finish(node, id, val.clone(), remote::now()),
            Err(_) => dedup.abort(node, id),
        }
    }
    result
}

fn run_inner(app: &AppHandle, node: &str, action: Action) -> Result<Value, String> {
    if let Action::Say { files, .. } | Action::NewTalk { files, .. } = &action {
        // Only what this phone sent: the message must not point the agent at any other file.
        own_files(files)?;
    }
    if let Action::Chat { slug, after, have, cards } = &action {
        let mut read = if action.in_window() { phone_window::ask(app, &json!(action), WRITE)? } else { chat(app, slug, after.as_deref(), false)? };
        if !cards {
            phone::strip_chat_cards(&mut read);
        }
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
        Action::ReplyToNotice { reply, text } => {
            let slug = crate::inbox::take_reply(app, &reply).ok_or("stale")?;
            // Only a chat message. No bot management, permission answer or terminal fallback.
            let ask = Action::Say { slug, text, files: vec![], quote: true, client_message_id: None };
            let answer = phone_window::ask(app, &json!(ask), WRITE)?;
            if answer.is_null() { return Err("stale".into()); }
            Ok(answer)
        }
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
            let talk = mirror::conversation(&state.sessions.chat_tmux()?, &state.hooks.state_dir, slug, None, CHAT_BYTES)?;
            Ok(phone::output(&talk.past.unwrap_or_default(), turn, id))
        }
        Action::Picture { ref path, width, offset, .. } if path.starts_with("artifact:") => {
            phone::picture::piece(&crate::pictures::host::file_of(app, &path["artifact:".len()..])?, width, offset)
        }
        Action::SavePicture { slug, id } => {
            crate::unlocked(&app.state::<lock::Lock>())?;
            let sessions = crate::build_remote_sessions(app);
            let root = sessions.iter().find(|s| s.slug == slug).map(|s| s.path.clone());
            let root = root.ok_or_else(|| tr!("Ta rozmowa nie jest w projekcie.", "This conversation is not in a project.").to_string())?;
            Ok(json!({ "path": crate::pictures::host::save_in(app, &id, None, Path::new(&root))? }))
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
        Action::AdoptSession { slug, manager_slug, summary } => {
            crate::unlocked(&app.state::<crate::lock::Lock>())?;
            let state_app = app.state::<App>();
            let chats = app.state::<crate::chat::Chats>();
            let ledger = app.state::<crate::manager_ledger::AppLedger>();
            let tiles = state_app.tiles(&chats);
            let sess = tiles.iter().find(|t| t.info.slug == slug).ok_or_else(|| "Nie znaleziono otwartej sesji.".to_string())?;
            let mgr = tiles.iter().find(|t| t.info.slug == manager_slug).ok_or_else(|| "Nie znaleziono sesji Kierownika.".to_string())?;
            if !crate::orchestrator::same_project(Path::new(&mgr.info.path), Path::new(&sess.info.path)) {
                return Err("Można oddać tylko sesję z tego samego projektu co Kierownik.".into());
            }
            let open_count = tiles
                .iter()
                .filter(|t| crate::tiles::parent_of(&state_app.hooks.state_dir, &t.info.slug).as_deref() == Some(manager_slug.as_str()))
                .count();
            if open_count >= crate::manager_ledger::MAX_OPEN_SESSIONS {
                return Err(format!("Kierownik ma już {open_count} otwartych sesji (limit {}).", crate::manager_ledger::MAX_OPEN_SESSIONS));
            }
            crate::tiles::remember_parent(&state_app.hooks.state_dir, &slug, Some(&manager_slug))?;
            let project_root = crate::project_memory::project_of(Path::new(&mgr.info.path)).unwrap_or_else(|| mgr.info.path.clone());
            let title = sess.title.clone().unwrap_or_else(|| sess.info.slug.clone());
            ledger.0.record_open(&manager_slug, &project_root, &slug, &title, "", &sess.info.agent, "", true, summary.as_deref().unwrap_or(""))?;
            let _ = app.emit(crate::manager_ledger::EVENT, ());
            done()
        }
        Action::DetachSession { slug, manager_slug } => {
            crate::unlocked(&app.state::<crate::lock::Lock>())?;
            crate::tiles::remember_parent(&app.state::<App>().hooks.state_dir, &slug, None)?;
            app.state::<crate::manager_ledger::AppLedger>().0.detach(&manager_slug, &slug)?;
            let _ = app.emit(crate::manager_ledger::EVENT, ());
            done()
        }
        Action::Choices => Ok(choices(app)),
        Action::NewSession { project, agent, branch, task, account } => new_session(app, project, agent, branch, task, account),
        Action::RunBot { id } => {
            crate::automations_run_now(app.clone(), app.state(), app.state(), id, None)?;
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
        Action::SecretCreate { label, value, conversation_id } => {
            let secrets = app
                .try_state::<crate::chat_secrets::AppSecrets>()
                .ok_or("Chat secrets store is unavailable")?;
            let meta = secrets.0.create(&label, &value, conversation_id)?;
            serde_json::to_value(meta).map_err(|e| e.to_string())
        }
        Action::SecretRevoke { id } => {
            let secrets = app
                .try_state::<crate::chat_secrets::AppSecrets>()
                .ok_or("Chat secrets store is unavailable")?;
            let meta = secrets.0.revoke(&id)?;
            serde_json::to_value(meta).map_err(|e| e.to_string())
        }
        Action::FrontState { path, dir, after_seq, epoch } => {
            let real = phone::allowed_path(&path, &folders(app), &env::home())?;
            let front = app
                .try_state::<crate::front::AppFront>()
                .ok_or("Front check engine is unavailable")?;
            if let Some(seq) = after_seq {
                let page = front.0.phone_events_since(
                    node,
                    &real,
                    dir.as_deref(),
                    seq,
                    epoch.as_deref(),
                );
                serde_json::to_value(page).map_err(|e| e.to_string())
            } else {
                let state = front.0.phone_state(node, &real, dir.as_deref());
                serde_json::to_value(state).map_err(|e| e.to_string())
            }
        }
        Action::FrontShot { path, dir, name, problem_id, width, offset } => {
            let real = phone::allowed_path(&path, &folders(app), &env::home())?;
            let front = app
                .try_state::<crate::front::AppFront>()
                .ok_or("Front check engine is unavailable")?;
            front.0.phone_shot_chunk(
                &real,
                dir.as_deref(),
                name.as_deref(),
                problem_id.as_deref(),
                width,
                offset,
            )
        }
        Action::FrontFix { path, dir, problem_ids } => {
            crate::unlocked(&app.state::<lock::Lock>())?;
            let real = phone::allowed_path(&path, &folders(app), &env::home())?;
            let front = app
                .try_state::<crate::front::AppFront>()
                .ok_or("Front check engine is unavailable")?;
            let res = front.0.fix_problems(&real, dir.as_deref(), &problem_ids)?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        Action::FrontKeep { path, dir, problem_id, kept } => {
            crate::unlocked(&app.state::<lock::Lock>())?;
            let real = phone::allowed_path(&path, &folders(app), &env::home())?;
            let front = app
                .try_state::<crate::front::AppFront>()
                .ok_or("Front check engine is unavailable")?;
            let _ = front.0.set_kept(&real, dir.as_deref(), &problem_id, kept)?;
            let state = front.0.phone_state(node, &real, dir.as_deref());
            serde_json::to_value(state).map_err(|e| e.to_string())
        }
        // The rest went to the window.
        _ => Err("not a valid request".into()),
    }
}

/// Only what a paired device has sent may be named in its message.
pub(crate) fn own_files(files: &[String]) -> Result<(), String> {
    let sent = uploads();
    if files.iter().all(|f| crate::peer::host::sent_here(f, &sent)) { Ok(()) } else { Err("not a file from this phone".into()) }
}

pub(crate) fn picked(files: &[String]) -> Result<Value, String> {
    Ok(json!(files.iter().map(|f| crate::chat::picked_attachment(Path::new(""), f.into())).collect::<Result<Vec<_>, _>>()?))
}

/// The action as the page gets it: with the bytes of the pictures, which the page itself may not read.
fn with_pictures(action: &Action) -> Result<Value, String> {
    let mut ask = json!(action);
    if let Action::Say { files, .. } | Action::NewTalk { files, .. } = action {
        ask["files"] = picked(files)?;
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
    let screen = screen::phone_abilities(&screen::screen_permissions());
    let mut computer = json!({
        "name": crate::computer_name(),
        "os": remote::host_os(),
        "locked": app.state::<lock::Lock>().is_locked(),
        "screenLocked": screen::computer_locked(),
        "battery": coffee::battery(),
        "celsius": app.try_state::<Arc<cpu::Monitor>>().and_then(|m| m.celsius()),
        "awake": app.state::<AppCoffee>().0.status().level != coffee::Level::Off,
        "evening": crate::evening::for_phone(app),
        "seesScreen": screen.sees,
        "controls": screen.controls,
        "unlocks": screen.unlocks,
        "network": network(),
        "messageDedup": true,
    });
    if screen.wayland {
        computer["screenLimit"] = json!("wayland");
    }
    computer
}

/// Where a wake-up packet for this computer goes once it sleeps.
fn network() -> Vec<Value> {
    if !cfg!(target_os = "macos") {
        return Vec::new();
    }
    let out = crate::background::command("/sbin/ifconfig").output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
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
    let mut child = crate::background::command(program).args(args).spawn().map_err(|e| format!("{program}: {e}"))?;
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
    screen::win_hand::wake();
    Ok(())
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
pub(crate) fn screen_on() -> Result<(), String> {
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
    let states = state.states(&app.state::<crate::chat::Chats>());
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
                .and_then(|tmux| mirror::conversation(&tmux, &state.hooks.state_dir, &s.slug, before.map(|l| l.rev.as_str()), LINE_BYTES).ok())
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
            // One that has said nothing yet may already ask, for example whether to trust the folder.
            let asks = states.iter().find(|x| x.slug == s.slug && x.state == crate::hooks::State::Waiting && x.event == "terminal").and_then(|x| x.message.clone());
            row["said"] = json!(asks.filter(|_| line.said.is_empty()).unwrap_or(line.said));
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
/// `usual_effort`: used as far as the model has it. `reason`: why Desk chose the model, when it did. `permission`: from
/// the session that gave the task, instead of the one in Options.
#[allow(clippy::too_many_arguments)]
pub(crate) fn begin(app: &AppHandle, slug: &str, text: &str, model: Option<&str>, effort: Option<&str>, usual_effort: Option<&str>, reason: Option<&str>, permission: Option<&str>) -> Result<(), phone_window::Miss> {
    let ask = json!({ "kind": "begin", "slug": slug, "text": text, "model": model, "effort": effort, "usualEffort": usual_effort, "reason": reason, "permission": permission });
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

/// Whether the chat of this tile is in Manager mode. `None`: nobody answered, or the window does not know that chat.
pub(crate) fn leads(app: &AppHandle, slug: &str) -> Option<bool> {
    told_manager(&phone_window::ask(app, &json!({ "kind": "account", "slug": slug }), READ).ok()?)
}

/// Only a plain yes or no counts: "I do not know this chat" must not widen what its sessions may do.
fn told_manager(answer: &Value) -> Option<bool> {
    answer["manager"].as_bool()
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

/// A further message for a session that is open already, queued behind its current turn (`when: "after"`).
/// Returns its place among what waits for the agent, 0 when the agent has it.
pub(crate) fn assign(app: &AppHandle, slug: &str, text: &str) -> Result<usize, String> {
    let answer = assign_with(app, slug, text, "after")?;
    Ok(answer["waiting"].as_u64().or_else(|| answer["position"].as_u64()).unwrap_or_default() as usize)
}

/// A further message for a session that is open already: where its tile works.
/// `when`: `"now"` (default — steer on Claude or safe interrupt on other agents) or `"after"` (queue after current turn).
pub(crate) fn assign_with(app: &AppHandle, slug: &str, text: &str, when: &str) -> Result<Value, String> {
    use phone_window::Miss;
    match phone_window::ask(app, &json!({ "kind": "assign", "slug": slug, "text": text, "when": when }), WRITE) {
        Ok(Value::Null) => {
            // An agent that works in a terminal keeps what is typed until it is free.
            let works = crate::build_remote_sessions(app).iter().any(|s| s.slug == slug && s.state.as_deref() == Some("working"));
            match crate::flow::host::send(app, None, slug, text) {
                Ok(()) if works => Ok(json!({
                    "status": "queued",
                    "position": 1,
                    "note": "The session runs in a terminal and is currently working; the task was placed in its input buffer and will run when the terminal is free.",
                })),
                Ok(()) => Ok(json!({ "status": "delivered", "via": "terminal" })),
                Err(e) if e == crate::flow::run::BUSY => Err(format!("nothing was sent: session {slug} works in its terminal, which now shows a question or a text that somebody is writing. Try again later")),
                Err(e) => Err(format!("nothing was sent to session {slug}: {e}")),
            }
        }
        Ok(answer) => Ok(answer),
        // The chat may have it: a second delivery would do the work twice.
        Err(Miss::Silent) => Err(format!("Desk's window did not confirm that session {slug} got the task; check it with read_conversation before you send it again")),
        Err(Miss::Failed(why)) => Err(format!("the task did not reach session {slug}: {why}")),
    }
}

/// Stops the running turn of a delegated session, holding or clearing its waiting queue.
pub(crate) fn stop_child(app: &AppHandle, slug: &str, clear_queue: bool) -> Result<Value, String> {
    use phone_window::Miss;
    match phone_window::ask(app, &json!({ "kind": "stopWork", "slug": slug, "clearQueue": clear_queue }), WRITE) {
        Ok(Value::Null) => {
            app.state::<App>().sessions.chat_tmux()?.send_key(slug, "Escape")?;
            Ok(json!({ "slug": slug, "stopped": true, "queue": "empty", "queued": 0 }))
        }
        Ok(answer) => Ok(answer),
        Err(Miss::Silent) => Err(format!("Desk's window did not confirm that session {slug} stopped; check it with list_sessions")),
        Err(Miss::Failed(why)) => Err(format!("could not stop session {slug}: {why}")),
    }
}

/// An order that Desk read from the words of the person themselves (`voice/orders.rs`), so nobody is asked again. The
/// answer is what to say.
pub(crate) fn carry_out(app: &AppHandle, usual: Option<&str>, order: crate::voice::orders::Order) -> Result<String, String> {
    use crate::voice::orders::{Order, named};
    let run = |act: &str, slug: Option<&str>, text: &str| {
        let mut order = json!({ "do": act });
        if let Some(slug) = slug { order["slug"] = slug.into(); }
        if !text.is_empty() { order["text"] = text.into(); }
        spoken(app, usual, &crate::mcp::Spoken::read(&order)?)
    };
    match order {
        Order::Write(text) => run("write", None, &text).map(|_| tr!("Wpisane.", "Written.").into()),
        Order::Send(text) => run("send", None, &text).map(|_| tr!("Wysłane.", "Sent.").into()),
        Order::Stop => run("stop", None, "").map(|_| tr!("Zatrzymane.", "Stopped.").into()),
        Order::Tell { session: None, text } => run("send", None, &text).map(|_| tr!("Wysłane.", "Sent.").into()),
        Order::Tell { session: Some(name), text } => {
            let all = conversations(app)?;
            let rows = all.as_array().into_iter().flatten().filter_map(|row| Some((row["id"].as_str()?, row["title"].as_str().unwrap_or_default())));
            let Some(slug) = named(&name, rows).map(str::to_string) else {
                return Err(tr!(format!("Nie wiem, o którą sesję chodzi: {name}."), format!("I do not know which session you mean: {name}.")));
            };
            run("send", Some(&slug), &text).map(|_| tr!(format!("Wysłane do sesji {name}."), format!("Sent to session {name}.")))
        }
    }
}

/// Said in the live conversation. A session that shows its terminal gets it there, as from the phone.
pub(crate) fn spoken(app: &AppHandle, usual: Option<&str>, said: &crate::mcp::Spoken) -> Result<Value, String> {
    crate::unlocked(&app.state::<lock::Lock>())?;
    let answer = phone_window::ask(app, &json!({ "kind": "spoken", "do": said.act, "slug": said.slug, "usual": usual, "text": said.text }), WRITE)?;
    let Some(slug) = said.slug.as_deref().filter(|_| answer.is_null()) else { return Ok(answer) };
    match said.act.as_str() {
        "stop" => app.state::<App>().sessions.chat_tmux()?.send_key(slug, "Escape")?,
        // Only into an empty prompt: never as the answer to a question that the agent shows there.
        "send" if !said.text.trim().is_empty() => crate::flow::host::send(app, None, slug, &said.text).map_err(|e| {
            if e == crate::flow::run::BUSY {
                tr!("Nic nie wysłano: terminal tej sesji pokazuje pytanie albo tekst, który ktoś pisze.", "Nothing was sent: the terminal of this session shows a question or a text that somebody is writing.").to_string()
            } else {
                e
            }
        })?,
        _ => return Err(tr!("Ta sesja pokazuje terminal, a nie czat. Możesz tam tylko wysłać tekst.", "This session shows its terminal, not a chat. You can only send a text there.").into()),
    }
    Ok(json!({ "slug": slug }))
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
    let ask = json!(Action::Chat { slug: slug.into(), after: after.map(Into::into), have: None, cards: true });
    if let Some(chat) = in_window(phone_window::ask(app, &ask, if sure { WRITE } else { READ }), sure)? {
        return Ok(chat);
    }
    let state = app.state::<App>();
    let talk = mirror::conversation(&state.sessions.chat_tmux()?, &state.hooks.state_dir, slug, after, CHAT_BYTES)?;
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
    let talks = phone_window::ask(app, &json!(Action::Talks { voice: false }), WRITE)?;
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
    let ask = Action::Chat { slug: id.into(), after: None, have: None, cards: true };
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
    let (path, account) = place_for(app, project, &agent, branch, task.as_deref(), account)?;
    start_in(app, path, agent, task, account)
}

/// A session for another computer, as a chat: the window here stays where it is. Returns its slug.
pub(crate) fn open_quietly(app: &AppHandle, project: String, agent: String, branch: Option<String>, account: Option<String>) -> Result<String, String> {
    let (path, account) = place_for(app, project, &agent, branch, None, account)?;
    app.open(&path, &agent, account, None, None, &[])
}

/// The folder and the account of a new session that a paired device asks for.
fn place_for(app: &AppHandle, project: String, agent: &str, branch: Option<String>, task: Option<&str>, account: Option<String>) -> Result<(String, Option<String>), String> {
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
                    crate::worktree_disk::commands::queue_session(&project, branch.trim(), None, agent, task.map(Into::into))?;
                    return Err(e);
                }
                made => made?.path,
            }
        }
        None => project,
    };
    Ok((path, account))
}

/// Opens a session in this folder and gives it the task, in its chat or its terminal.
pub(crate) fn start_in(app: &AppHandle, path: String, agent: String, task: Option<String>, account: Option<String>) -> Result<Value, String> {
    // A window that does not answer cannot give the task to a chat.
    let in_chat = app.starts_in_chat(&agent).unwrap_or_default();
    let (slug, missed) = open_and_tell(app, in_chat, &path, &agent, task, account, StartChoice::default(), |_| Ok(()))?;
    if let Some(miss) = missed {
        let why = String::from(miss);
        return Err(format!("{} {why}", tr!("Sesja jest otwarta, ale zadanie do niej nie doszło:", "The session is open, but the task did not reach it:")));
    }
    Ok(json!({ "slug": slug }))
}

/// Model and effort inherited or requested for a newly opened session.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct StartChoice {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub usual_effort: Option<String>,
}

/// What `open_and_tell` needs from Desk and its window. The tests have a window of their own.
pub(crate) trait Opener {
    fn starts_in_chat(&self, agent: &str) -> Result<bool, phone_window::Miss>;
    /// `extra`: arguments for the agent in the terminal.
    fn open(&self, path: &str, agent: &str, account: Option<String>, model: Option<String>, effort: Option<String>, extra: &[String]) -> Result<String, String>;
    /// Types the text in the terminal once the agent there takes it.
    fn paste(&self, slug: &str, text: String);
    fn focus(&self, slug: &str, path: &str);
    fn begin(&self, slug: &str, text: &str, choice: &StartChoice) -> Result<(), phone_window::Miss>;
}

impl Opener for AppHandle {
    fn starts_in_chat(&self, agent: &str) -> Result<bool, phone_window::Miss> {
        starts_in_chat(self, agent, false)
    }

    fn open(&self, path: &str, agent: &str, account: Option<String>, model: Option<String>, effort: Option<String>, extra: &[String]) -> Result<String, String> {
        let instance = chat_mcp::next_instance(self, path, agent);
        crate::open_session_selected(
            self, path.into(), agent.into(), instance, None, None, false, account, 0, crate::tiles::View::Chat, model, effort, extra, None, false, false, lock::Permit::Unlocked,
        )
    }

    fn paste(&self, slug: &str, text: String) {
        let (app, slug) = (self.clone(), slug.to_string());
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

    fn focus(&self, slug: &str, path: &str) {
        let _ = chat_mcp::focus_session(self, slug, path, "", "");
    }

    fn begin(&self, slug: &str, text: &str, choice: &StartChoice) -> Result<(), phone_window::Miss> {
        begin(self, slug, text, choice.model.as_deref(), choice.effort.as_deref(), choice.usual_effort.as_deref(), None, None)
    }
}

/// tmux takes at most 16 KB for a whole command; a longer first message is typed in.
const ARGUMENT_BYTES: usize = 8 * 1024;

/// Opens a session, brings it to the front and gives it its first message where its tile works: in the chat or in the
/// terminal. `opened` runs before the window turns to the session. Returns its slug, and what kept the message from
/// its chat.
#[allow(clippy::too_many_arguments)]
pub(crate) fn open_and_tell(
    desk: &impl Opener, in_chat: bool, path: &str, agent: &str, task: Option<String>, account: Option<String>, choice: StartChoice, opened: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(String, Option<phone_window::Miss>), String> {
    let task = task.map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    let (for_chat, task) = if in_chat { (task, None) } else { (None, task) };
    // These two take the first message as an argument, so it cannot get lost while they start.
    let (extra, later) = match (agent, task) {
        ("claude" | "codex", Some(t)) if !t.starts_with('-') && t.len() <= ARGUMENT_BYTES => (vec![t], None),
        (_, t) => (Vec::new(), t),
    };
    let (term_model, term_effort) = if in_chat {
        (None, None)
    } else {
        (choice.model.clone(), choice.effort.clone().or_else(|| choice.usual_effort.clone()))
    };
    let slug = desk.open(path, agent, account, term_model, term_effort, &extra)?;
    if let Some(text) = later {
        desk.paste(&slug, text);
    }
    opened(&slug)?;
    desk.focus(&slug, path);
    let missed = for_chat.and_then(|text| desk.begin(&slug, &text, &choice).err());
    Ok((slug, missed))
}

// ------------------------------------------------------------------ usage ----

fn usage(app: &AppHandle) -> Value {
    usage_in(&env::support_dir(), &env::home(), &app.state::<App>().hooks.state_dir)
}

/// The accounts and readings of the screen "Accounts and limits", also of an account without a reading.
/// Gemini CLI gives no limit outside a conversation, so its empty card is omitted while Antigravity stays.
fn usage_in(support: &Path, home: &Path, state_dir: &Path) -> Value {
    let agents: Vec<String> = accounts::AGENTS.into_iter().filter(|a| *a != "gemini").map(String::from).collect();
    let mut reports = accounts::report(support, home, state_dir, &agents);
    let rows: Vec<Value> = accounts::list(support, home)
        .into_iter()
        .filter(|a| !(a.agent == "gemini" && a.api_provider.is_none()))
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

    /// M-36: a window that does not know the chat of a lead must not pass for "it is no Manager".
    #[test]
    fn only_a_plain_answer_tells_whether_a_chat_is_a_manager() {
        assert_eq!(told_manager(&json!({ "agent": "claude", "manager": true })), Some(true));
        assert_eq!(told_manager(&json!({ "agent": "claude", "manager": false })), Some(false));
        for unknown in [Value::Null, json!({}), json!({ "manager": null }), json!({ "manager": "no" })] {
            assert_eq!(told_manager(&unknown), None, "{unknown}");
        }
    }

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
        let expected_ids: Vec<String> = accounts::list(&support, &home)
            .into_iter()
            .filter(|a| !(a.agent == "gemini" && a.api_provider.is_none()))
            .map(|a| a.id)
            .collect();
        assert_eq!(ids, expected_ids.iter().map(String::as_str).collect::<Vec<_>>(), "the accounts and the order of the screen without Gemini CLI");
        assert!(!ids.contains(&"gemini-default"));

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
    fn the_phone_gets_fresh_codex_limits_after_early_reset() {
        use crate::usage::fake;
        let t = tempfile::tempdir().unwrap();
        let (support, home, state) = (t.path().join("s"), t.path().join("h"), t.path().join("state"));
        std::fs::create_dir_all(&support).unwrap();
        let week = fake::clock() + 4 * 86_400;
        let five = fake::clock() + 5 * 3600;
        let day = home.join(".codex/sessions/2026/12/26");
        std::fs::create_dir_all(&day).unwrap();
        let stale = json!({"payload": {"rate_limits": {"secondary": {"used_percent": 100.0, "window_minutes": 10080, "resets_at": week}}}});
        std::fs::write(day.join("rollout-a.jsonl"), format!("{stale}\n")).unwrap();

        let at = chrono::DateTime::from_timestamp(fake::clock() as i64, 0).unwrap().with_timezone(&chrono::Local);
        crate::spent::note(&support, "codex", "codex-default", "You've hit your weekly limit · resets in 3 days", at, None).unwrap();

        fake::wait(300);
        fake::codex_answer_for(
            &home.join(".codex"),
            Ok(json!({
                "ordinaryUsageAllowed": true,
                "rateLimits": {
                    "limitId": "codex",
                    "primary": {"usedPercent": 12, "windowDurationMins": 300, "resetsAt": five},
                    "secondary": {"usedPercent": 2, "windowDurationMins": 10080, "resetsAt": week}
                }
            })),
        );
        let got = usage_in(&support, &home, &state);
        let codex = got["accounts"].as_array().unwrap().iter().find(|r| r["account"] == "codex-default").unwrap();
        let fmt = |key: &str| {
            codex[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|w| format!("{} {}", w["label"].as_str().unwrap(), w["usedPercent"].as_f64().unwrap().round()))
                .collect::<Vec<_>>()
        };
        assert_eq!(fmt("windows"), ["5h 12", "7d 2"]);
        assert_eq!(fmt("all"), ["5h 12", "7d 2"]);
        assert!(codex["checkedAt"].is_u64() && codex.get("problem").is_none());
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
