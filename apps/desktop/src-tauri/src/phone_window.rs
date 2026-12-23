//! What a paired phone asks for and only the main window knows: the chats in the tiles, Rozmowy, the bots' chats
//! and Dot. They run in the page (`src/phone/`), so the phone and the computer show one conversation.

use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Mutex, mpsc};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

const EVENT: &str = "phone://ask";

#[derive(Debug, PartialEq)]
pub enum Miss {
    /// No answer in time. The window may still have done it.
    Silent,
    Failed(String),
}

impl From<Miss> for String {
    fn from(miss: Miss) -> Self {
        match miss {
            Miss::Silent => tr!("Okno Deska na komputerze nie odpowiada.", "The Desk window on the computer does not answer.").into(),
            Miss::Failed(why) => why,
        }
    }
}

type Answer = Result<Value, String>;

#[derive(Default)]
struct Waiting {
    next: u64,
    asks: HashMap<u64, mpsc::Sender<Answer>>,
}

static WAITING: Mutex<Option<Waiting>> = Mutex::new(None);

fn waiting<T>(work: impl FnOnce(&mut Waiting) -> T) -> T {
    work(WAITING.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default())
}

fn wait(send: impl FnOnce(u64) -> Result<(), String>, time: Duration) -> Result<Value, Miss> {
    let (tx, rx) = mpsc::channel();
    let id = waiting(|w| {
        w.next += 1;
        w.asks.insert(w.next, tx);
        w.next
    });
    let answer = match send(id) {
        Ok(()) => rx.recv_timeout(time).map_err(|_| Miss::Silent).and_then(|a| a.map_err(Miss::Failed)),
        Err(e) => Err(Miss::Failed(e)),
    };
    waiting(|w| w.asks.remove(&id));
    answer
}

/// Asks the page and waits. `null` is an answer too: the window has nothing to do with it.
pub fn ask(app: &AppHandle, ask: &Value, time: Duration) -> Result<Value, Miss> {
    wait(|id| app.emit_to("main", EVENT, json!({ "id": id, "ask": ask })).map_err(|e| e.to_string()), time)
}

fn answered(id: u64, answer: Answer) {
    if let Some(tx) = waiting(|w| w.asks.remove(&id)) {
        let _ = tx.send(answer);
    }
}

#[tauri::command]
pub fn phone_answer(id: u64, ok: Option<Value>, error: Option<String>) {
    answered(id, error.map_or(Ok(ok.unwrap_or_default()), Err));
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatNotice {
    Waiting,
    Finished,
}

/// A chat of the page asks something or has finished: no hook tells that, unlike for a terminal (`state_watch.rs`).
/// `id` names this one event. A second notice of the same event is dropped.
#[tauri::command]
pub fn phone_chat_notice(remote: State<crate::remote::RemoteState>, kind: ChatNotice, id: String) -> Result<(), String> {
    remote.push().chat(kind, &id, crate::remote::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_reaches_the_one_who_asked() {
        let time = Duration::from_secs(5);
        let ok = wait(|id| { std::thread::spawn(move || answered(id, Ok(json!(7)))); Ok(()) }, time);
        assert_eq!(ok, Ok(json!(7)));
        let bad = wait(|id| { answered(id, Err("no".into())); Ok(()) }, time);
        assert_eq!(bad, Err(Miss::Failed("no".into())));
    }

    #[test]
    fn silence_ends_and_a_late_answer_is_dropped() {
        let mut asked = 0;
        assert_eq!(wait(|id| { asked = id; Ok(()) }, Duration::from_millis(10)), Err(Miss::Silent));
        answered(asked, Ok(Value::Null));
        assert!(waiting(|w| !w.asks.contains_key(&asked)));
    }
}
