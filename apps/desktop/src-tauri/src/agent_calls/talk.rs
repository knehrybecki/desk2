//! Claude called and somebody answered on this computer: Claude's own spoken conversation runs in that very session,
//! so what is said there is work for the session, with all it already knows.

use super::runtime::{call_back, check_call_active, check_hook_permission, Active, Calls, WORK_LIMIT};
use super::terminal::Agent;
use crate::claude_call::{self as call, Phase, Said};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const EVENT: &str = "agent-call://talk";
const POLL: Duration = Duration::from_millis(200);
/// A request spoken just before hanging up reaches the session a moment later.
const LAST_WORDS: Duration = Duration::from_secs(8);

fn active(app: &AppHandle, id: &str) -> Result<Active, String> {
    let calls = app.state::<Calls>();
    let on_the_line = calls.active.lock().unwrap();
    on_the_line.get(id).cloned().ok_or("Połączenie zakończone.".into())
}

fn press(app: &AppHandle, a: &Active, keys: [&str; 2]) -> Result<(), String> {
    app.state::<crate::App>().sessions.call_tmux()?.call_keys(&a.target.pane, &keys)
}

fn phase(app: &AppHandle, a: &Active) -> Result<(Option<Phase>, String), String> {
    let frame = a.target.frame(app, 0)?;
    Ok((call::phase(&frame.text), frame.text))
}

fn hang_up(app: &AppHandle, a: &Active) {
    // Without a call these keys would do something else.
    if matches!(phase(app, a), Ok((Some(_), _))) {
        let _ = press(app, a, call::HANG_UP_KEYS);
    }
}

fn at_work(event: &str) -> bool {
    matches!(event, "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "PostToolUseFailure")
}

/// Ready when Claude listens. Any error means that Desk has to listen and speak itself.
#[tauri::command]
pub async fn agent_call_talk(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || start(&app, &id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn agent_call_mute(app: AppHandle, id: String) -> Result<(), String> {
    crate::unlocked(&app.state::<crate::lock::Lock>())?;
    press(&app, &active(&app, &id)?, call::MUTE_KEYS)
}

fn start(app: &AppHandle, id: &str) -> Result<(), String> {
    check_call_active(app, id)?;
    let a = active(app, id)?;
    if a.target.agent != Agent::Claude {
        return Err("Ten agent nie prowadzi rozmów sam.".into());
    }
    let hook = a.target.hook(app, &a.session)?.ok_or("Brak stanu tej sesji.")?;
    check_hook_permission(&hook)?;
    // The command would wait in the queue and begin a call when nobody expects it.
    if at_work(&hook.event) {
        return Err("Claude jeszcze pracuje.".into());
    }
    let path = hook.transcript.filter(|p| p.is_file()).ok_or("Brak transkryptu tej sesji.")?;
    let words = call::Tail::from_end(&path);
    if phase(app, &a)?.0.is_none() {
        app.state::<crate::App>().sessions.call_tmux()?.type_call_command(&a.target.pane, call::START, |frame, typed| {
            check_call_active(app, id)?;
            a.target.agent.check_command(&frame.command)?;
            if crate::mirror::shows_permission_dialog(&frame.text) {
                return Err("Agent czeka na zgodę w osobnym oknie.".into());
            }
            // Somebody has left unsent words there: they must not go out with the command.
            if typed && call::composer(&frame.text) != Some(call::START) {
                return Err("W polu wiadomości sesji jest już tekst.".into());
            }
            Ok(())
        })?;
    }
    let asked = Instant::now();
    loop {
        std::thread::sleep(POLL);
        if let Err(e) = check_call_active(app, id) {
            // It may appear only now.
            std::thread::sleep(Duration::from_secs(1));
            hang_up(app, &a);
            return Err(e);
        }
        let (phase, screen) = phase(app, &a)?;
        match phase {
            Some(Phase::Connecting) => {}
            Some(_) => break,
            // At first the screen may still show why an earlier call ended.
            None if asked.elapsed() > Duration::from_millis(1500) => {
                if let Some(reason) = call::trouble(&screen) {
                    return Err(reason.into());
                }
            }
            None => {}
        }
        if asked.elapsed() > call::CONNECT_LIMIT {
            hang_up(app, &a);
            return Err("Claude nie odebrał połączenia na czas.".into());
        }
    }
    let (app, id) = (app.clone(), id.to_string());
    std::thread::spawn(move || follow(app, id, a, path, words));
    Ok(())
}

/// As long as somebody is on the line, and then as long as the session works on what they have asked for.
fn follow(app: AppHandle, id: String, a: Active, path: PathBuf, mut words: call::Tail) {
    let tell = |mode: &str, text: &str| {
        let _ = app.emit_to("main", EVENT, serde_json::json!({ "id": id, "mode": mode, "text": text }));
    };
    let ended = |reason: &str| {
        let _ = app.emit_to("main", EVENT, serde_json::json!({ "id": id, "ended": true, "text": reason }));
    };
    let mut shown = Phase::Listening;
    let mut missing: Option<Instant> = None;
    let mut result = String::new();
    while active(&app, &id).is_ok() {
        match phase(&app, &a) {
            Ok((Some(now), _)) => {
                missing = None;
                if now != shown {
                    shown = now;
                    tell(now.mode(), "");
                }
            }
            // A redraw may leave the line out for a moment.
            Ok((None, screen)) if missing.get_or_insert_with(Instant::now).elapsed() > Duration::from_secs(2) => {
                ended(call::trouble(&screen).unwrap_or_default());
                break;
            }
            Ok(_) => {}
            Err(e) => return ended(&e),
        }
        for said in words.read(&path) {
            match said {
                Said::Person(text) => tell(shown.mode(), &format!("Ty: {text}")),
                Said::Claude(text) => tell(shown.mode(), &format!("Claude: {text}")),
                Said::Written(text) => result = text,
                Said::TurnEnd => {}
            }
        }
        std::thread::sleep(POLL);
    }
    hang_up(&app, &a);

    let left = Instant::now();
    let mut working = false;
    while left.elapsed() < if working { WORK_LIMIT } else { LAST_WORDS } {
        let Ok(Some(hook)) = a.target.hook(&app, &a.session) else { return };
        for said in words.read(&path) {
            if let Said::Written(text) = said {
                result = text;
            }
        }
        if at_work(&hook.event) {
            working = true;
        } else if working && hook.event == "Stop" {
            return call_back(&app, &a.session, &result);
        }
        std::thread::sleep(Duration::from_secs(1));
    }
}

/// Desk closes, the sessions stay: none of them may go on listening.
pub fn hang_up_all(app: &AppHandle) {
    let Some(calls) = app.try_state::<Calls>() else { return };
    let on_the_line: Vec<_> = calls.active.lock().unwrap().values().cloned().collect();
    on_the_line.iter().filter(|a| a.target.agent == Agent::Claude).for_each(|a| hang_up(app, a));
}
