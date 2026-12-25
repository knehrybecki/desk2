//! A bot with the reply "Dzwoni" calls when its run ends. It says its name, why it calls and what came out of the run.
//! After that one talks in the bot's own conversation (`bot:<id>`), on the computer and on the phone alike.

use crate::agent_calls::{Calls, Destination, in_short, minute};
use crate::remote::{self, PendingCall, PendingCalls, StartedCall, TurnWaiter};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime};

const PREFIX: &str = "bot-call-";
const RINGS_FOR: Duration = Duration::from_secs(60);
/// How long a call waits for a free line and an unlocked Desk.
const WAITS_FOR: Duration = Duration::from_secs(60 * 60);
/// A job given in the call may take long.
const WORK_LIMIT: Duration = Duration::from_secs(12 * 60 * 60);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Caller {
    pub id: String,
    pub name: String,
    pub agent: String,
    pub project: String,
}

#[derive(Clone)]
struct Ring {
    caller: Caller,
    greeting: String,
}

/// Somebody answered on the phone. On the computer the window leads the conversation itself.
#[derive(Clone)]
struct Active {
    caller: Caller,
    /// What the bot said first. Its conversation learns it with the first words of the person.
    greeting: Option<String>,
    waiter: Arc<TurnWaiter>,
}

#[derive(Default)]
struct Line {
    ringing: HashMap<String, Ring>,
    active: HashMap<String, Active>,
}

static LINE: LazyLock<Mutex<Line>> = LazyLock::new(Mutex::default);

fn line() -> MutexGuard<'static, Line> {
    LINE.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn is_call(id: &str) -> bool {
    id.starts_with(PREFIX)
}

/// Marks that belong on a screen, not in speech.
fn plain(words: &str) -> String {
    let lines = words.lines().map(|line| {
        line.trim().trim_start_matches(['#', '-', '*', '>', ' ']).replace(['*', '`'], "")
    });
    lines.filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
}

fn introduce(name: &str, why: &str, words: &str) -> String {
    format!("Siema, tu {}. {why} {}", name.trim(), in_short(&plain(words))).trim().into()
}

/// What the bot says about a run that has just ended.
pub fn about_run(name: &str, trigger: &str, failed: bool, answer: &str) -> String {
    let why = match trigger {
        _ if failed => "Dzwonię, bo zadanie się nie udało.",
        "schedule" | "catch-up" => "Dzwonię z wynikiem zaplanowanej pracy.",
        "manual" => "Dzwonię, bo zlecona praca jest skończona.",
        _ => "Dzwonię, bo coś się wydarzyło i jest już wynik.",
    };
    introduce(name, why, answer)
}

/// What the bot says when it calls the owner on demand (`call_owner` MCP tool).
pub fn on_request(name: &str, reason: &str, message: &str) -> String {
    let why = plain(reason);
    let why = if why.is_empty() {
        "Dzwonię, tak jak prosiłeś.".to_string()
    } else if why.ends_with(['.', '!', '?', '…']) {
        why
    } else {
        format!("{why}.")
    };
    introduce(name, &why, message)
}

/// Rings immediately on demand (e.g. when the owner asks the bot to call them).
/// Unlike scheduled `call`, this does not silently drop during quiet hours and reports immediately
/// if the owner is done for today, Desk is locked, another call is active, or an explicit phone target is not paired.
pub fn call_now<R: Runtime>(
    app: &AppHandle<R>,
    caller: Caller,
    greeting: String,
    target: Option<Destination>,
) -> Result<(String, Destination), String> {
    if app.try_state::<crate::lock::Lock>().is_some_and(|l| l.is_locked()) {
        return Err("Desk jest zablokowany.".into());
    }
    if crate::evening::is_silent(app) {
        return Err(tr!("Trwa cisza do rana i nikt teraz nie dzwoni. Zostaw wynik w rozmowie.", "It is silent until the morning and nobody calls now. Leave the result in the conversation.").into());
    }
    let (busy, configured) = app
        .try_state::<Calls>()
        .map(|calls| {
            let e = calls.store.engine.lock().unwrap();
            let busy = e.history.iter().any(|r| r.status == "ringing" || r.status == "answered");
            (busy, e.rules.destination)
        })
        .unwrap_or((false, Destination::Both));
    if busy {
        return Err("Trwa już inne połączenie.".into());
    }
    let phone_ready = app
        .try_state::<remote::RemoteState>()
        .is_some_and(|r| r.devices().iter().any(|d| d.device.terminal_access));
    let destination = match target {
        Some(Destination::Phone) if !phone_ready => {
            return Err("Sparuj telefon i włącz przy nim „Terminal na telefonie” w „Zdalnie i telefon”.".into());
        }
        Some(dest) => dest,
        None if configured == Destination::Phone && !phone_ready => Destination::Mac,
        None => configured,
    };
    let ring = Ring { caller: caller.clone(), greeting: greeting.clone() };
    let id = take_line(ring).ok_or("Trwa już inne połączenie bota.")?;
    let app_owned = app.clone();
    let id_owned = id.clone();
    std::thread::spawn(move || {
        ring_out(&app_owned, &id_owned, &caller, &greeting, destination);
    });
    Ok((id, destination))
}

/// Rings as soon as the line is free. In the quiet hours there is no call; the result stays in the bot's history.
pub fn call<R: Runtime>(app: AppHandle<R>, caller: Caller, greeting: String) {
    std::thread::spawn(move || {
        let until = Instant::now() + WAITS_FOR;
        while Instant::now() < until {
            let Some(calls) = app.try_state::<Calls>() else { return };
            let (quiet, busy, destination) = {
                let e = calls.store.engine.lock().unwrap();
                let busy = e.history.iter().any(|r| r.status == "ringing" || r.status == "answered");
                (e.is_quiet(remote::now(), minute()), busy, e.rules.destination)
            };
            if quiet {
                return;
            }
            let locked = app.try_state::<crate::lock::Lock>().is_some_and(|l| l.is_locked());
            let ring = Ring { caller: caller.clone(), greeting: greeting.clone() };
            if !busy && !locked && let Some(id) = take_line(ring) {
                return ring_out(&app, &id, &caller, &greeting, destination);
            }
            std::thread::sleep(Duration::from_secs(3));
        }
    });
}

/// The id of the new call, or None while another bot is on the line.
fn take_line(ring: Ring) -> Option<String> {
    let mut line = line();
    if !line.ringing.is_empty() || !line.active.is_empty() {
        return None;
    }
    let id = format!("{PREFIX}{:016x}", rand::random::<u64>());
    line.ringing.insert(id.clone(), ring);
    Some(id)
}

fn ring_out<R: Runtime>(app: &AppHandle<R>, id: &str, caller: &Caller, greeting: &str, destination: Destination) {
    let title = format!("{} dzwoni", caller.name.trim());
    // The result is for the person who answers, not for a lock screen.
    let reason = "Bot ma dla Ciebie wynik swojej pracy.";
    let project = (!caller.project.is_empty()).then(|| caller.project.clone());
    if matches!(destination, Destination::Phone | Destination::Both) {
        if let Some(pending) = app.try_state::<PendingCalls>() {
            pending.push(PendingCall {
                id: id.into(),
                agent: caller.agent.clone(),
                title: title.clone(),
                reason: reason.into(),
                project: project.clone(),
                initial_prompt: None,
                ts: remote::now(),
            });
        }
        if let Some(remote) = app.try_state::<remote::RemoteState>() {
            let _ = remote.push().enable_calls();
            let _ = remote.poll_push(&crate::remote_delivery::HttpSender);
        }
    }
    if matches!(destination, Destination::Mac | Destination::Both) {
        let _ = app.emit_to("main", "call://incoming", serde_json::json!({
            "id": id, "agent": caller.agent, "title": title, "subtitle": "Bot", "reason": reason,
            "greeting": greeting, "botId": caller.id, "cwd": project,
        }));
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
        }
    }
    std::thread::sleep(RINGS_FOR);
    if claim(app, id) {
        let _ = app.emit("call://remote-handled", id);
        let to_phone = matches!(destination, Destination::Phone | Destination::Both);
        let name = caller.name.trim();
        let name = if name.is_empty() { "Bot" } else { name };
        crate::owner_events::missed_call(
            app,
            id,
            &format!("bot:{}", caller.id),
            &caller.agent,
            name,
            "Bot",
            "bot ma dla Ciebie wynik swojej pracy.",
            "bot has a result for you.",
            true,
            to_phone,
        );
    }
}

fn take<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<Ring> {
    let ring = line().ringing.remove(id)?;
    if let Some(pending) = app.try_state::<PendingCalls>() {
        pending.take(id, remote::now());
    }
    if let Some(remote) = app.try_state::<remote::RemoteState>() {
        remote.push().wake();
    }
    Some(ring)
}

/// Whoever claims the ring has it: it is answered, declined or over. Only one can.
pub fn claim<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    take(app, id).is_some()
}

/// Answered on the phone.
pub fn answer(app: &AppHandle, id: &str) -> Result<StartedCall, String> {
    crate::unlocked(&app.state::<crate::lock::Lock>())?;
    let ring = take(app, id).ok_or("To połączenie już nie dzwoni.")?;
    let greeting = Some(ring.greeting.clone());
    line().active.insert(id.into(), Active { caller: ring.caller, greeting: greeting.clone(), waiter: Arc::default() });
    Ok(StartedCall { call_id: id.into(), project: None, greeting })
}

pub fn say(app: &AppHandle, id: &str, text: &str) -> Result<String, String> {
    crate::unlocked(&app.state::<crate::lock::Lock>())?;
    let (waiter, turn) = {
        let mut line = line();
        let active = line.active.get_mut(id).ok_or("Połączenie zakończone.")?;
        let waiter = active.waiter.clone();
        if text.trim().is_empty() {
            // The phone's earlier request timed out: keep waiting for that turn.
            let turn = waiter.running_turn().ok_or("Brak trwającej odpowiedzi.")?;
            (waiter, turn)
        } else {
            let turn = waiter.begin()?;
            let ask = serde_json::json!({
                "kind": "botCallSay", "call": id, "id": active.caller.id, "text": text, "greeting": active.greeting.take(),
            });
            let (app, id, active) = (app.clone(), id.to_string(), active.clone());
            std::thread::spawn(move || work(&app, &id, &active, &ask));
            (waiter, turn)
        }
    };
    waiter.wait_turn(turn, remote::CALL_TURN_TIMEOUT)
}

/// The window asks right before it gives the words to the bot, which may have been busy for long: a call that is over
/// (also because the phone was unpaired) or a locked Desk starts nothing.
#[tauri::command]
pub fn bot_call_live(app: AppHandle, id: String) -> bool {
    !app.state::<crate::lock::Lock>().is_locked() && is_live(&id)
}

/// The window reports what the bot is doing and what it has written so far during the active turn.
#[tauri::command]
pub fn bot_call_progress(id: String, activity: Option<String>, text: Option<String>) {
    let waiter = {
        let line = line();
        line.active.get(&id).map(|a| a.waiter.clone())
    };
    if let Some(waiter) = waiter {
        waiter.set_activity(activity);
        if let Some(text) = text {
            waiter.set_text(text);
        }
    }
}

pub fn progress(id: &str) -> Result<remote::CallProgress, String> {
    let waiter = line()
        .active
        .get(id)
        .map(|a| a.waiter.clone())
        .ok_or("Połączenie zakończone.")?;
    Ok(waiter.progress())
}

fn is_live(id: &str) -> bool {
    line().active.contains_key(id)
}

/// One turn of the bot in the window. When the person has hung up meanwhile, the bot calls back with the answer.
fn work(app: &AppHandle, id: &str, active: &Active, ask: &serde_json::Value) {
    let reply = crate::phone_window::ask(app, ask, WORK_LIMIT).map_err(String::from);
    let line = line();
    if !line.active.contains_key(id) {
        drop(line);
        let (why, words) = match &reply {
            Ok(said) => ("Dzwonię, bo zlecona praca jest skończona.", said["text"].as_str().unwrap_or_default()),
            Err(error) => ("Dzwonię, bo zadanie się nie udało.", error.as_str()),
        };
        return call(app.clone(), active.caller.clone(), introduce(&active.caller.name, why, words));
    }
    match reply {
        Ok(said) => active.waiter.set_text(said["text"].as_str().unwrap_or_default().to_string()),
        Err(error) => active.waiter.fail(error),
    }
    active.waiter.finish(false);
}

pub fn end(id: &str) {
    if let Some(active) = line().active.remove(id) {
        active.waiter.fail("Połączenie zakończone.".into());
        active.waiter.finish(false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    static TEST_LINE_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn a_bot_says_its_name_why_it_calls_and_the_result() {
        assert_eq!(
            about_run("Poranek", "schedule", false, "## Raport\n\n- **Testy** przechodzą.\n- `main` jest czysty."),
            "Siema, tu Poranek. Dzwonię z wynikiem zaplanowanej pracy. Raport\nTesty przechodzą.\nmain jest czysty."
        );
        assert_eq!(about_run("Naprawy", "manual", false, ""), "Siema, tu Naprawy. Dzwonię, bo zlecona praca jest skończona.");
        assert_eq!(
            about_run("Naprawy", "gitPush", true, "Brak sieci."),
            "Siema, tu Naprawy. Dzwonię, bo zadanie się nie udało. Brak sieci."
        );
        assert!(about_run("Naprawy", "gitPush", false, "").contains("coś się wydarzyło"));
    }

    #[test]
    fn one_bot_calls_at_a_time_and_one_person_answers() {
        let _guard = TEST_LINE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let app = tauri::test::mock_app();
        app.manage(PendingCalls::default());
        let ring = || Ring {
            caller: Caller { id: "b1".into(), name: "Naprawy".into(), agent: "claude".into(), project: String::new() },
            greeting: "Siema, tu Naprawy.".into(),
        };
        let id = take_line(ring()).unwrap();
        assert!(is_call(&id) && !is_call("agent-call-1"));
        assert!(take_line(ring()).is_none());
        assert!(claim(app.handle(), &id));
        assert!(!claim(app.handle(), &id), "somebody has it already");
        let next = take_line(ring()).unwrap();
        let Ring { caller, .. } = take(app.handle(), &next).unwrap();
        line().active.insert(next.clone(), Active { caller, greeting: None, waiter: Arc::default() });
        assert!(is_live(&next));
        end(&next);
        assert!(!is_live(&next), "words that still wait are not given to the bot");
    }

    #[test]
    fn on_request_formats_direct_call_greeting_and_call_now_respects_lock_and_busy() {
        let _guard = TEST_LINE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        assert_eq!(
            on_request("Test", "", ""),
            "Siema, tu Test. Dzwonię, tak jak prosiłeś."
        );
        assert_eq!(
            on_request("Test", "Chciałeś pogadać", "## Temat\n- `plan`"),
            "Siema, tu Test. Chciałeś pogadać. Temat\nplan"
        );
        let app = tauri::test::mock_app();
        app.manage(PendingCalls::default());
        let lock = crate::lock::Lock::default();
        lock.set_locked_for_test(true);
        app.manage(lock);
        let caller = Caller { id: "b2".into(), name: "Test".into(), agent: "claude".into(), project: String::new() };
        assert!(call_now(app.handle(), caller.clone(), "Siema".into(), Some(Destination::Mac)).is_err());
        app.state::<crate::lock::Lock>().set_locked_for_test(false);
        assert!(call_now(app.handle(), caller.clone(), "Siema".into(), Some(Destination::Phone)).is_err(), "unpaired phone refused");
        let tmp = tempfile::tempdir().unwrap();
        app.manage(crate::evening::Evening::new(tmp.path()));
        crate::evening::silence(app.handle()).until(remote::now() + 60);
        assert!(call_now(app.handle(), caller.clone(), "Siema".into(), Some(Destination::Mac)).is_err(), "done for today");
        assert!(line().ringing.is_empty());
        crate::evening::silence(app.handle()).until(0);
        let (id, dest) = call_now(app.handle(), caller.clone(), "Siema".into(), Some(Destination::Mac)).unwrap();
        assert_eq!(dest, Destination::Mac);
        assert!(call_now(app.handle(), caller, "Siema".into(), Some(Destination::Mac)).is_err(), "line busy");
        assert!(claim(app.handle(), &id));
    }

    #[test]
    fn bot_call_progress_tracks_live_activity_and_text_without_duplicating_final_reply() {
        let _guard = TEST_LINE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let id = "bot-call-progress-test";
        let waiter = Arc::new(TurnWaiter::default());
        line().active.insert(
            id.into(),
            Active {
                caller: Caller { id: "b3".into(), name: "Bot".into(), agent: "claude".into(), project: String::new() },
                greeting: None,
                waiter: waiter.clone(),
            },
        );
        let turn = waiter.begin().unwrap();
        bot_call_progress(id.into(), Some("Czytam plik".into()), Some("Pierwsze zdanie. ".into()));
        assert_eq!(
            progress(id).unwrap(),
            remote::CallProgress {
                activity: Some("Czytam plik".into()),
                text: Some("Pierwsze zdanie. ".into()),
            }
        );
        // Final snapshot replaces partial text rather than duplicating it.
        waiter.set_text("Pierwsze zdanie. Drugie zdanie.".into());
        waiter.finish(false);
        assert_eq!(waiter.wait_turn(turn, Duration::ZERO).unwrap(), "Pierwsze zdanie. Drugie zdanie.");
        end(id);
        assert!(progress(id).is_err(), "closed bot call refuses progress");
    }
}
