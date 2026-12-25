use super::terminal::Agent;
use super::*;
use crate::tmux::{CallFrame, CallPane};
use chrono::Timelike;
use std::cell::Cell;
use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub struct Calls {
    pub store: Store,
    pub(super) active: Mutex<BTreeMap<String, Active>>,
}
#[derive(Clone)]
pub(super) struct Active {
    pub(super) session: Session,
    pub(super) target: CallTarget,
    waiter: Arc<crate::remote::TurnWaiter>,
    /// The turn that nobody waits for any more: its end is a reason to call back. 0: none.
    left: Arc<AtomicU64>,
}
impl Active {
    /// The agent is still at it, so it calls back when it is done.
    fn leave(&self) {
        if self.waiter.in_progress() {
            self.left.store(self.waiter.turn(), Ordering::Release);
        }
    }
    fn is_left(&self, turn: u64) -> bool {
        self.left.load(Ordering::Acquire) == turn
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct CallTarget {
    pub(super) pane: CallPane,
    pub(super) agent: Agent,
    claude_id: Option<String>,
}

impl CallTarget {
    fn pin(app: &AppHandle, session: &Session) -> Result<Self, String> {
        let agent =
            Agent::from_id(&session.agent).ok_or("Ten agent nie obsługuje połączeń z sesją.")?;
        let state = app.state::<crate::App>();
        let pane = state.sessions.call_tmux()?.call_pane(&session.slug)?;
        let claude_id = if agent == Agent::Claude {
            read_claude_hook(app, session)?.session_id
        } else {
            None
        };
        let target = Self {
            pane,
            agent,
            claude_id,
        };
        target.frame(app, 0)?;
        Ok(target)
    }

    pub(super) fn frame(&self, app: &AppHandle, history: u32) -> Result<CallFrame, String> {
        let frame = app
            .state::<crate::App>()
            .sessions
            .call_tmux()?
            .call_frame(&self.pane, history)?;
        self.agent.check_command(&frame.command)?;
        Ok(frame)
    }

    pub(super) fn hook(
        &self,
        app: &AppHandle,
        session: &Session,
    ) -> Result<Option<crate::mirror::HookState>, String> {
        let Some(id) = &self.claude_id else {
            return Ok(None);
        };
        let state = read_claude_hook(app, session)?;
        if state.session_id.as_ref() != Some(id) {
            return Err("Rozmowa w sesji zmieniła się.".into());
        }
        Ok(Some(state))
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    rules: Rules,
    agents: Vec<String>,
    sessions: Vec<Session>,
    history: Vec<Ring>,
    phone_ready: bool,
}
pub(crate) fn minute() -> u16 {
    let n = chrono::Local::now();
    (n.hour() * 60 + n.minute()) as u16
}
fn sessions(app: &AppHandle) -> Vec<Session> {
    app.state::<crate::App>()
        .sessions
        .list()
        .into_iter()
        .filter(|s| Agent::from_id(&s.agent).is_some())
        .map(|s| Session {
            slug: s.slug,
            agent: s.agent,
            path: s.path,
        })
        .collect()
}
const PHONE_BLOCKED: &str =
    "Sparuj telefon i włącz przy nim „Terminal na telefonie” w „Zdalnie i telefon”.";

fn ready(app: &AppHandle) -> bool {
    let remote = app.state::<crate::remote::RemoteState>();
    remote.is_running() && remote.devices().iter().any(|d| d.device.terminal_access)
}
#[tauri::command]
pub fn agent_calls_status(app: AppHandle) -> Result<Status, String> {
    crate::unlocked(&app.state::<crate::lock::Lock>())?;
    let calls = app.state::<Calls>();
    let e = calls.store.engine.lock().unwrap();
    let sessions = sessions(&app);
    let mut agents: BTreeSet<_> =
        crate::agents::list(&crate::layout::load(&app.state::<crate::App>().layout_path).agents)
            .into_iter()
            .filter(|a| a.installed && a.id != "shell")
            .map(|a| a.id)
            .collect();
    agents.extend(sessions.iter().map(|s| s.agent.clone()));
    Ok(Status {
        rules: e.rules.clone(),
        agents: agents.into_iter().collect(),
        sessions,
        history: e.history.iter().rev().cloned().collect(),
        phone_ready: ready(&app),
    })
}
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TestCallResult {
    pub status: &'static str,
    pub confirmed: bool,
    pub message: String,
}

fn describe_phone_test_reach(reach: Option<crate::remote_delivery::CallReach>) -> Result<TestCallResult, String> {
    use crate::remote_delivery::CallReach;
    match reach {
        Some(CallReach::Confirmed) => Ok(TestCallResult {
            status: "confirmed",
            confirmed: true,
            message: "Telefon potwierdził dzwonek.".into(),
        }),
        Some(CallReach::OldApp) => Ok(TestCallResult {
            status: "unknown_old_app",
            confirmed: false,
            message: "Starsza aplikacja na telefonie nie potwierdza dzwonka — Desk nie wie, czy telefon zadzwonił.".into(),
        }),
        Some(CallReach::Blocked) => Err(
            "Telefon odebrał sygnał, ale system wyciszył dzwonek (sprawdź Nie przeszkadzać i uprawnienia w aplikacji na telefonie).".into(),
        ),
        Some(CallReach::SentUnconfirmed) => Err(
            "Powiadomienie wysłano przez serwer (APNs/ntfy), ale telefon nie potwierdził, że dzwoni.".into(),
        ),
        None => Err(
            "Telefon nie potwierdził dzwonka w ciągu 12 s. Sprawdź w aplikacji na telefonie sekcję „Czy telefon może dzwonić”.".into(),
        ),
    }
}

#[tauri::command]
pub fn agent_calls_save(app: AppHandle, rules: Rules) -> Result<(), String> {
    crate::unlocked(&app.state::<crate::lock::Lock>())?;
    rules.validate()?;
    let calls = app.state::<Calls>();
    let mut e = calls.store.engine.lock().unwrap();
    let old = e.rules.clone();
    let targets_phone = matches!(rules.destination, Destination::Phone | Destination::Both);
    e.rules = rules;
    if let Err(err) = calls.store.save(&e) {
        e.rules = old;
        return Err(err);
    }
    drop(e);
    if targets_phone && let Some(remote) = app.try_state::<crate::remote::RemoteState>() {
        let _ = remote.push().enable_calls();
    }
    Ok(())
}
/// iroh is the authenticated, paired transport. Merely choosing Phone does not pair or enable a server.
pub struct IrohPhonePush<'a>(pub &'a AppHandle);
impl PhonePush for IrohPhonePush<'_> {
    fn ring(&self, r: &Ring) -> Result<(), String> {
        if !ready(self.0) {
            return Err(PHONE_BLOCKED.into());
        }
        self.0
            .state::<crate::remote::PendingCalls>()
            .push(crate::remote::PendingCall {
                id: r.id.clone(),
                agent: r.session.agent.clone(),
                title: r.title(),
                reason: r.reason.text().into(),
                project: Some(r.session.path.clone()),
                initial_prompt: None,
                ts: r.at,
            });
        // Wake push delivery immediately (on a background thread, since `dispatch` holds the engine lock).
        let app = self.0.clone();
        std::thread::spawn(move || {
            if let Some(remote) = app.try_state::<crate::remote::RemoteState>() {
                let _ = remote.push().enable_calls();
                let _ = remote.poll_push(&crate::remote_delivery::HttpSender);
            }
        });
        Ok(())
    }
}
fn dispatch(app: &AppHandle, r: &Ring) -> Result<(), String> {
    if app.state::<crate::lock::Lock>().is_locked() {
        return Err("Desk jest zablokowany.".into());
    }
    let target = match &r.target {
        Some(target) => target
            .frame(app, 0)
            .and_then(|_| target.hook(app, &r.session))
            .map(|_| target.clone()),
        None if !r.reminder => CallTarget::pin(app, &r.session),
        None => Err("Sesja poprzedniego połączenia nie jest już dostępna.".into()),
    };
    let target = target.inspect_err(|_| {
        let _ = finish(app, &r.id, "ended");
    })?;
    let calls = app.state::<Calls>();
    let mut engine = calls.store.engine.lock().unwrap();
    let ring = engine
        .history
        .iter_mut()
        .find(|saved| saved.id == r.id && saved.status == "ringing")
        .ok_or("To połączenie już nie dzwoni.")?;
    ring.target = Some(target);
    route(
        r,
        |r| {
            let project = std::path::Path::new(&r.session.path)
                .file_name()
                .unwrap_or_default()
                .to_string_lossy();
            let _=app.emit_to("main","call://incoming",serde_json::json!({
            "id":r.id,"agent":r.session.agent,"title":r.title(),
            "subtitle":project,"reason":r.reason.text(),"greeting":r.spoken(&situation(app,&r.session)),
            "cwd":r.session.path,"sessionSlug":r.session.slug,
        }));
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
            }
        },
        &IrohPhonePush(app),
    )
}
#[tauri::command]
pub async fn agent_calls_test(app: AppHandle, slug: String) -> Result<TestCallResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::unlocked(&app.state::<crate::lock::Lock>())?;
        let session = sessions(&app)
            .into_iter()
            .find(|s| s.slug == slug)
            .ok_or("Wybierz działającą sesję agenta.")?;
        let calls = app.state::<Calls>();
        let mut e = calls.store.engine.lock().unwrap();
        let targets_phone = matches!(e.rules.destination, Destination::Phone | Destination::Both);
        if targets_phone && !ready(&app) {
            return Err(PHONE_BLOCKED.into());
        }
        let ring = e
            .observe(&session, Event::Test, crate::remote::now(), minute())
            .ok_or("Trwa inne połączenie albo cisza.")?;
        calls.store.save(&e)?;
        drop(e);
        if targets_phone && let Some(remote) = app.try_state::<crate::remote::RemoteState>() {
            let _ = remote.push().enable_calls();
        }
        dispatch(&app, &ring)?;
        if !targets_phone {
            return Ok(TestCallResult {
                status: "mac_only",
                confirmed: true,
                message: "Dzwoni na Macu.".into(),
            });
        }
        let reach = app
            .try_state::<crate::remote::RemoteState>()
            .and_then(|r| r.push().wait_call_reach(&ring.id, Duration::from_secs(12), Duration::from_millis(2500)));
        describe_phone_test_reach(reach)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn agent_call_finish(app: AppHandle, id: String, status: String) -> Result<(), String> {
    crate::unlocked(&app.state::<crate::lock::Lock>())?;
    if !["declined", "later", "ended"].contains(&status.as_str()) {
        return Err("Nieprawidłowy stan połączenia.".into());
    }
    finish(&app, &id, &status)
}
pub fn finish(app: &AppHandle, id: &str, status: &str) -> Result<(), String> {
    let calls = app.state::<Calls>();
    let mut e = calls.store.engine.lock().unwrap();
    if !e.finish(id, status, crate::remote::now()) {
        return Err("Połączenie nie jest już aktywne.".into());
    }
    calls.store.save(&e)?;
    app.state::<crate::remote::PendingCalls>()
        .take(id, crate::remote::now());
    if let Some(remote) = app.try_state::<crate::remote::RemoteState>() {
        remote.push().wake();
    }
    let _ = app.emit("call://remote-handled", id);
    Ok(())
}
pub fn is_call(app: &AppHandle, id: &str) -> bool {
    app.state::<Calls>()
        .store
        .engine
        .lock()
        .unwrap()
        .history
        .iter()
        .any(|r| r.id == id)
}
/// The caller's live pane was pinned before dispatch, on both desktop and phone.
pub fn answer(app: &AppHandle, id: &str) -> Result<crate::remote::StartedCall, String> {
    crate::unlocked(&app.state::<crate::lock::Lock>())?;
    let calls = app.state::<Calls>();
    let mut e = calls.store.engine.lock().unwrap();
    let ring = e
        .history
        .iter()
        .find(|r| {
            r.id == id && r.status == "ringing" && crate::remote::now().saturating_sub(r.at) < 60
        })
        .cloned()
        .ok_or("To połączenie już nie dzwoni.")?;
    let greeting = ring.spoken(&situation(app, &ring.session));
    let target = ring
        .target
        .ok_or("Brak działającego panelu tego połączenia.")?;
    target.frame(app, 0)?;
    target.hook(app, &ring.session)?;
    e.finish(id, "answered", crate::remote::now());
    calls.store.save(&e)?;
    calls.active.lock().unwrap().insert(
        id.into(),
        Active {
            session: ring.session.clone(),
            target,
            waiter: Arc::new(crate::remote::TurnWaiter::default()),
            left: Arc::default(),
        },
    );
    app.state::<crate::remote::PendingCalls>()
        .take(id, crate::remote::now());
    Ok(crate::remote::StartedCall {
        call_id: id.into(),
        project: Some(ring.session.path),
        greeting: Some(greeting),
    })
}
/// Only Claude tells Desk about its conversation; the others give their name, project and reason.
fn situation(app: &AppHandle, session: &Session) -> Situation {
    if Agent::from_id(&session.agent) != Some(Agent::Claude) {
        return Situation::default();
    }
    let Ok(hook) = read_claude_hook(app, session) else {
        return Situation::default();
    };
    let ask = hook.is_permission().then(|| {
        let input = hook.tool_input.as_ref();
        input
            .and_then(|input| input["description"].as_str())
            .filter(|words| !words.trim().is_empty())
            .map(str::to_string)
            .or_else(|| hook.tool_name.as_ref().map(|tool| format!("zgodę na narzędzie {tool}")))
    });
    Situation {
        topic: hook.transcript.as_deref().and_then(crate::conversations::title_of),
        ask: ask.flatten(),
    }
}
fn read_claude_hook(
    app: &AppHandle,
    session: &Session,
) -> Result<crate::mirror::HookState, String> {
    let state =
        crate::mirror::read_hook_state(&app.state::<crate::App>().hooks.state_dir, &session.slug)
            .ok_or("Sesja nie udostępniła jeszcze stanu rozmowy.")?;
    if state.event == "SessionEnd" || state.session_id.is_none() {
        return Err("Sesja zakończyła się.".into());
    }
    Ok(state)
}
#[tauri::command]
pub fn agent_call_answer(app: AppHandle, id: String) -> Result<String, String> {
    answer(&app, &id).map(|s| s.call_id)
}
#[tauri::command]
pub async fn agent_call_say(app: AppHandle, id: String, text: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || say(&app, &id, &text))
        .await
        .map_err(|e| e.to_string())?
}
pub fn progress(app: &AppHandle, id: &str) -> Result<crate::remote::CallProgress, String> {
    let waiter = app
        .state::<Calls>()
        .active
        .lock()
        .unwrap()
        .get(id)
        .map(|a| a.waiter.clone())
        .ok_or("Połączenie zakończone.")?;
    Ok(waiter.progress())
}

/// Seconds until the earliest expected agent call (a snoozed ring or a session waiting for approval).
pub fn next_wake_secs(app: &AppHandle, now: u64) -> Option<u32> {
    let calls = app.try_state::<Calls>()?;
    let (mut soonest, approval_on, delay_secs, agents, phone_dest) = {
        let e = calls.store.engine.lock().unwrap();
        let phone_dest = matches!(e.rules.destination, Destination::Phone | Destination::Both);
        (
            e.next_wake_secs(now),
            e.rules.approval,
            u64::from(e.rules.approval_minutes) * 60,
            e.rules.agents.clone(),
            phone_dest,
        )
    };
    if !phone_dest {
        return None;
    }
    if approval_on {
        let dir = app.state::<crate::App>().hooks.state_dir.clone();
        for s in sessions(app) {
            if !agents.contains(&s.agent) {
                continue;
            }
            if let Some(st) = crate::mirror::read_hook_state(&dir, &s.slug).filter(|st| st.is_permission()) {
                let due = st.ts.saturating_add(delay_secs);
                let left = u32::try_from(due.saturating_sub(now)).unwrap_or(u32::MAX);
                soonest = Some(soonest.map_or(left, |cur| cur.min(left)));
            }
        }
    }
    soonest
}

pub fn say(app: &AppHandle, id: &str, text: &str) -> Result<String, String> {
    crate::unlocked(&app.state::<crate::lock::Lock>())?;
    let a = app
        .state::<Calls>()
        .active
        .lock()
        .unwrap()
        .get(id)
        .cloned()
        .ok_or("Połączenie zakończone.")?;
    let waiter = a.waiter.clone();
    let turn = if text.trim().is_empty() {
        waiter.running_turn().ok_or("Brak trwającej odpowiedzi.")?
    } else {
        let clean = crate::mirror::sanitize(text);
        if clean.len() > 16 * 1024 || clean.trim().is_empty() {
            return Err("Wiadomość jest pusta lub zbyt długa.".into());
        }
        let state = a.target.hook(app, &a.session)?;
        let transcript = state
            .map(|state| -> Result<_, String> {
                check_hook_permission(&state)?;
                let path = state
                    .transcript
                    .clone()
                    .filter(|p| p.is_file())
                    .ok_or("Brak transkryptu tej sesji.")?;
                let pos = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
                Ok((path, pos, state))
            })
            .transpose()?;
        let backend = app.state::<crate::App>();
        let tmux = backend.sessions.call_tmux()?;
        let clean = if transcript.is_none() {
            // This is a message in an interactive composer, where slash and
            // shell prefixes are commands. A single line also keeps tmux
            // from translating embedded newlines into terminal keys.
            let line = clean.split_whitespace().collect::<Vec<_>>().join(" ");
            if line.starts_with(['/', '!']) {
                format!("Odpowiedź z połączenia: {line}")
            } else {
                line
            }
        } else {
            clean
        };
        let echoes = Cell::new(0);
        let history = if transcript.is_some() {
            0
        } else {
            TERMINAL_REPLY_HISTORY
        };
        let turn = waiter.begin()?;
        let result = tmux.paste_call_text(&a.target.pane, &clean, history, |frame, pasted| {
            check_call_active(app, id)?;
            if let Some(current) = a.target.hook(app, &a.session)? {
                a.target.agent.check_command(&frame.command)?;
                check_hook_permission(&current)?;
                if crate::mirror::shows_permission_dialog(&frame.text) {
                    return Err("Agent czeka na zgodę w osobnym oknie.".into());
                }
            } else {
                a.target
                    .agent
                    .check_input(&frame, pasted.then_some(clean.as_str()))?;
                if !pasted {
                    echoes.set(a.target.agent.echo_count(&frame, &clean));
                }
            }
            Ok(())
        });
        if let Err(err) = result {
            waiter.cancel();
            return Err(err);
        }
        let handle = app.clone();
        let call = id.to_string();
        let echoes = echoes.get();
        std::thread::spawn(move || {
            if let Some((path, pos, state)) = transcript {
                follow_claude_reply(handle, call, a, turn, path, pos, state);
            } else {
                follow_terminal_reply(handle, call, a, turn, clean, echoes);
            }
        });
        turn
    };
    waiter.wait_turn(turn, crate::remote::CALL_TURN_TIMEOUT)
}
const TERMINAL_REPLY_HISTORY: u32 = 200;
/// How long an agent may show no sign that it took the words.
const REPLY_DEADLINE: Duration = Duration::from_secs(120);
/// A job may take the whole night.
pub(super) const WORK_LIMIT: Duration = Duration::from_secs(12 * 60 * 60);
const REPLY_POLL_INTERVAL: Duration = Duration::from_millis(250);

/// Often while somebody listens, then seldom.
fn pause(started: Instant) {
    std::thread::sleep(if started.elapsed() < REPLY_DEADLINE {
        REPLY_POLL_INTERVAL
    } else {
        Duration::from_secs(2)
    });
}

/// Follow the turn as long as somebody is on the line, or has left it for the agent to call back.
/// A lock does not matter here: it ends the call, and that is how the person leaves it.
fn check_turn(app: &AppHandle, id: &str, a: &Active, turn: u64) -> Result<(), String> {
    let on_the_line = app.state::<Calls>().active.lock().unwrap().contains_key(id);
    if a.waiter.turn() == turn && (on_the_line || a.is_left(turn)) {
        return Ok(());
    }
    Err("Połączenie zakończone.".into())
}

/// Waits for a free line and an unlocked Desk. In the quiet hours there is no call.
pub(super) fn call_back(app: &AppHandle, session: &Session, words: &str) {
    let until = Instant::now() + Duration::from_secs(60 * 60);
    while Instant::now() < until {
        if !app.state::<crate::lock::Lock>().is_locked() {
            let calls = app.state::<Calls>();
            let mut e = calls.store.engine.lock().unwrap();
            if e.is_quiet(crate::remote::now(), minute()) {
                return;
            }
            let event = Event::Done { words: words.into() };
            if let Some(ring) = e.observe(session, event, crate::remote::now(), minute()) {
                let _ = calls.store.save(&e);
                drop(e);
                let _ = dispatch(app, &ring);
                return;
            }
        }
        std::thread::sleep(Duration::from_secs(3));
    }
}

pub(super) fn check_call_active(app: &AppHandle, id: &str) -> Result<(), String> {
    crate::unlocked(&app.state::<crate::lock::Lock>())?;
    if !app.state::<Calls>().active.lock().unwrap().contains_key(id) {
        return Err("Połączenie zakończone.".into());
    }
    Ok(())
}

pub(super) fn check_hook_permission(state: &crate::mirror::HookState) -> Result<(), String> {
    if state.is_permission() {
        return Err("Agent czeka na zgodę. Otwórz okno zatwierdzenia.".into());
    }
    Ok(())
}

fn fail_turn(waiter: &crate::remote::TurnWaiter, message: String) {
    waiter.fail(message);
    waiter.finish(false);
}
fn follow_terminal_reply(
    app: AppHandle,
    id: String,
    a: Active,
    turn: u64,
    prompt: String,
    echoes: usize,
) {
    let started = Instant::now();
    // It is done, or has not begun, and its answer cannot be read.
    let mut idle_since = started;
    let mut previous = None;
    while started.elapsed() < WORK_LIMIT && idle_since.elapsed() < REPLY_DEADLINE {
        let frame = match check_turn(&app, &id, &a, turn)
            .and_then(|_| a.target.frame(&app, TERMINAL_REPLY_HISTORY))
        {
            Ok(frame) => frame,
            Err(error) => return fail_turn(&a.waiter, error),
        };
        let reply = a.target.agent.reply(&frame, &prompt, echoes);
        if let Some(text) = &reply {
            if reply == previous {
                if a.is_left(turn) {
                    return call_back(&app, &a.session, text);
                }
                a.waiter.push(text);
                a.waiter.finish(false);
                return;
            }
        }
        if a.target.agent.check_input(&frame, None).is_err() {
            idle_since = Instant::now();
            a.waiter.set_activity(Some(crate::remote::working_session_activity()));
        }
        previous = reply;
        pause(started);
    }
    if a.is_left(turn) {
        return call_back(&app, &a.session, "");
    }
    fail_turn(
        &a.waiter,
        "Nie udało się odczytać odpowiedzi z terminala tej sesji.".into(),
    );
}

fn follow_claude_reply(
    app: AppHandle,
    id: String,
    a: Active,
    turn: u64,
    path: PathBuf,
    mut pos: u64,
    mut last_hook: crate::mirror::HookState,
) {
    let started = Instant::now();
    let mut replay = crate::mirror::Replay::new(a.target.claude_id.clone());
    let mut partial = String::new();
    // The words since its last step: the result, not the whole story.
    let mut result = String::new();
    let mut took_it = false;
    while started.elapsed() < if took_it { WORK_LIMIT } else { REPLY_DEADLINE } {
        let state = check_turn(&app, &id, &a, turn)
            .and_then(|_| a.target.hook(&app, &a.session))
            .and_then(|state| state.ok_or("Sesja zakończyła się.".into()));
        match &state {
            // Nobody is on the line: the consent waits on the screen, and the job goes on after it.
            Ok(hook) if hook.is_permission() && !a.is_left(turn) => {
                return fail_turn(
                    &a.waiter,
                    "Agent czeka na zgodę. Otwórz okno zatwierdzenia.".into(),
                );
            }
            Err(error) => return fail_turn(&a.waiter, error.clone()),
            _ => {}
        }
        if let Ok(mut f) = std::fs::File::open(&path) {
            let mut bytes = Vec::new();
            if f.seek(SeekFrom::Start(pos)).is_ok()
                && f.take(2 * 1024 * 1024).read_to_end(&mut bytes).is_ok()
            {
                pos += bytes.len() as u64;
                took_it |= !bytes.is_empty();
                partial.push_str(&String::from_utf8_lossy(&bytes));
                if partial.len() > 2 * 1024 * 1024 {
                    fail_turn(&a.waiter, "Odpowiedź przekracza limit rozmowy.".into());
                    return;
                }
                if let Some(cut) = partial.rfind('\n') {
                    let done: String = partial.drain(..=cut).collect();
                    let mut events = vec![];
                    for line in done.lines() {
                        replay.line(line, &mut |_| false, &mut events);
                    }
                    if let Ok(ref hook) = state {
                        if *hook != last_hook {
                            replay.hook(hook, &mut events);
                            last_hook = hook.clone();
                        }
                    }
                    for event in events {
                        match event {
                            crate::chat::ChatEvent::TextDelta { text } => {
                                a.waiter.push(&text);
                                result.push_str(&text);
                            }
                            crate::chat::ChatEvent::ThinkingDelta { .. } => {
                                a.waiter.set_activity(Some(crate::remote::thinking_activity()));
                            }
                            crate::chat::ChatEvent::ToolCall { name, input, .. } => {
                                result.clear();
                                a.waiter.separate_text();
                                a.waiter.set_activity(Some(crate::remote::describe_tool_activity(&name, &input)));
                            }
                            crate::chat::ChatEvent::ToolResult { .. } => {
                                a.waiter.set_activity(Some(crate::remote::thinking_activity()));
                            }
                            crate::chat::ChatEvent::TurnEnd { interrupted, .. } => {
                                if !a.is_left(turn) {
                                    a.waiter.finish(interrupted);
                                } else if !interrupted {
                                    call_back(&app, &a.session, &result);
                                }
                                return;
                            }
                            crate::chat::ChatEvent::Error { message } => {
                                fail_turn(&a.waiter, message);
                                return;
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
        if let Ok(ref hook) = state {
            if *hook != last_hook {
                let mut events = vec![];
                replay.hook(hook, &mut events);
                last_hook = hook.clone();
                if events
                    .iter()
                    .any(|e| matches!(e, crate::chat::ChatEvent::TurnEnd { .. }))
                {
                    if a.is_left(turn) {
                        call_back(&app, &a.session, &result);
                    } else {
                        a.waiter.finish(false);
                    }
                    return;
                }
            }
        }
        pause(started);
    }
    fail_turn(
        &a.waiter,
        "Agent nie odpowiedział w ciągu dwóch minut. Sesja nadal działa.".into(),
    );
}
fn notify_missed(app: &AppHandle, ring: &Ring) {
    let to_phone = matches!(ring.destination, Destination::Phone | Destination::Both);
    let name = ring.name();
    crate::owner_events::missed_call(
        app,
        &ring.id,
        &ring.session.slug,
        &ring.session.agent,
        name,
        name,
        ring.reason.missed_pl(),
        ring.reason.missed_en(),
        false,
        to_phone,
    );
}

fn dispatch_or_record_undelivered(app: &AppHandle, ring: &Ring) {
    if dispatch(app, ring).is_err() && ring.destination == Destination::Phone {
        let calls = app.state::<Calls>();
        let mut e = calls.store.engine.lock().unwrap();
        // Only if still `ringing` (a `CallTarget::pin` failure already marked it `ended`).
        let still_ringing = e.history.iter().any(|r| r.id == ring.id && r.status == "ringing");
        if still_ringing && e.mark_undelivered(&ring.id) {
            let _ = calls.store.save(&e);
            drop(e);
            notify_missed(app, ring);
        }
    }
}

pub fn end(app: &AppHandle, id: &str) {
    let active = {
        let calls = app.state::<Calls>();
        let mut on_the_line = calls.active.lock().unwrap();
        // Before the line is free: the one who follows the turn must never see neither.
        if let Some(a) = on_the_line.get(id) {
            a.leave();
        }
        on_the_line.remove(id)
    };
    if let Some(active) = active {
        fail_turn(&active.waiter, "Połączenie zakończone.".into());
    }
    let _ = finish(app, id, "ended");
}
#[tauri::command]
pub fn agent_call_end(app: AppHandle, id: String) {
    end(&app, &id)
}
/// Watcher callback: process every structured tool result rather than sampling only the last one.
pub fn hook_event(app: &AppHandle, path: &std::path::Path) {
    let Some(calls) = app.try_state::<Calls>() else {
        return;
    };
    let Some(slug) = crate::hooks::state_slug(path) else {
        return;
    };
    let Some(s) = sessions(app).into_iter().find(|s| s.slug == slug) else {
        return;
    };
    let Some(v) = std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
    else {
        return;
    };
    let Some(event) = tool_event(&v) else { return };
    let mut e = calls.store.engine.lock().unwrap();
    let r = e.observe(&s, event, crate::remote::now(), minute());
    let saved = calls.store.save(&e).is_ok();
    drop(e);
    if saved {
        if let Some(r) = r {
            dispatch_or_record_undelivered(app, &r);
        }
    }
}
pub fn setup(app: &AppHandle, support: &std::path::Path) {
    let store = Store::new(support.join("agent-calls.json"));
    let enable_phone_calls = {
        let mut e = store.engine.lock().unwrap();
        e.silence = crate::evening::silence(app);
        matches!(e.rules.destination, Destination::Phone | Destination::Both)
            && (e.rules.approval || e.rules.tests || e.rules.deploy || e.rules.limit)
    };
    if enable_phone_calls && let Some(remote) = app.try_state::<crate::remote::RemoteState>() {
        let _ = remote.push().enable_calls();
    }
    app.manage(Calls {
        store,
        active: Mutex::new(BTreeMap::new()),
    });
    let handle = app.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let now = crate::remote::now();
            let calls = handle.state::<Calls>();
            let mut e = calls.store.engine.lock().unwrap();
            let before = e.history.clone();
            let seen_before = e.seen.clone();
            let mut rings = e.tick(now, minute());
            if !handle.state::<crate::lock::Lock>().is_locked() {
                for s in sessions(&handle) {
                    let dir = handle.state::<crate::App>().hooks.state_dir.clone();
                    let state = crate::mirror::read_hook_state(&dir, &s.slug);
                    let event = state
                        .filter(|s| s.is_permission())
                        .map_or(Event::NotWaiting, |s| Event::Approval { since: s.ts });
                    if let Some(r) = e.observe(&s, event, now, minute()) {
                        rings.push(r);
                    }
                    // Existing statusline output, never fetch a provider or read login credentials.
                    if let Some(v) = std::fs::read(dir.join(format!("{}.status", s.slug)))
                        .ok()
                        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
                    {
                        for key in ["five_hour", "seven_day"] {
                            let w = &v["rate_limits"][key];
                            if let (Some(used), Some(reset)) =
                                (w["used_percentage"].as_f64(), w["resets_at"].as_u64())
                            {
                                if let Some(r) =
                                    e.observe(&s, Event::Limit { used, reset }, now, minute())
                                {
                                    rings.push(r);
                                }
                            }
                        }
                    }
                }
            }
            let expired: Vec<Ring> = e
                .history
                .iter()
                .filter(|r| {
                    r.status == "missed"
                        && before.iter().any(|b| b.id == r.id && b.status == "ringing")
                })
                .cloned()
                .collect();
            let remote = handle.try_state::<crate::remote::RemoteState>();
            for ring in &expired {
                if ring.destination == Destination::Phone
                    && remote.as_ref().is_none_or(|r| !r.push().was_call_reached(&ring.id))
                {
                    e.mark_undelivered(&ring.id);
                }
            }
            if e.history != before || e.seen != seen_before {
                let _ = calls.store.save(&e);
            }
            drop(e);
            for ring in expired {
                handle.state::<crate::remote::PendingCalls>().take(&ring.id, now);
                if let Some(r) = handle.try_state::<crate::remote::RemoteState>() {
                    r.push().wake();
                }
                let _ = handle.emit("call://remote-handled", &ring.id);
                notify_missed(&handle, &ring);
            }
            for r in rings {
                dispatch_or_record_undelivered(&handle, &r);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn call_error_finishes_waiter_without_hanging_or_sending_another_turn() {
        let waiter = crate::remote::TurnWaiter::default();
        let turn = waiter.begin().unwrap();
        fail_turn(&waiter, "Sesja zakończona".into());
        assert_eq!(
            waiter.wait_turn(turn, Duration::ZERO),
            Err("Sesja zakończona".into())
        );
        assert!(!waiter.running());
    }

    #[test]
    fn test_call_only_succeeds_on_confirmation_and_admits_uncertainty_for_older_app() {
        use crate::remote_delivery::CallReach;
        let ok = describe_phone_test_reach(Some(CallReach::Confirmed)).unwrap();
        assert!(ok.confirmed);
        assert_eq!(ok.status, "confirmed");

        let old = describe_phone_test_reach(Some(CallReach::OldApp)).unwrap();
        assert!(!old.confirmed);
        assert_eq!(old.status, "unknown_old_app");
        assert!(old.message.contains("nie wie"));

        assert!(describe_phone_test_reach(Some(CallReach::Blocked)).is_err());
        assert!(describe_phone_test_reach(Some(CallReach::SentUnconfirmed)).is_err());
        assert!(describe_phone_test_reach(None).is_err());
    }
}
