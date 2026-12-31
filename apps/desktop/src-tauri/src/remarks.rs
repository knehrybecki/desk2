//! Remarks said in a live conversation that was started from a session: "this is too small". The assistant hands over
//! the words with `note_for_session`; Desk adds the picture of the moment when they were said, with the place of the
//! pointer, and keeps them until the person sends or deletes them. Nothing here sends anything: the window does it.
//!
//! The picture has to be from the beginning of the sentence, and only its end tells whether it was a remark. So one
//! picture for a sentence waits in memory, and goes to the disk only with a remark.
#![cfg_attr(not(feature = "voice"), allow(dead_code))]

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

/// The conversation is for talking about a screen, not for dictating a book.
const MOST: usize = 60;
const OVER: &str = "This conversation is over";
const LONGEST: usize = 1000;
const LONGEST_TITLE: usize = 120;
/// Sentences whose picture waits: the assistant may need a moment, and the person already says the next thing.
const SHOTS: usize = 3;
/// An older picture shows something else.
const FRESH: Duration = Duration::from_secs(60);
/// Remarks that nobody came back to: of a closed session, and of any other.
const CLOSED_KEPT_MS: i64 = 30 * 24 * 60 * 60 * 1000;
const KEPT_MS: i64 = 3 * CLOSED_KEPT_MS;
/// Antigravity shows a sentence word by word: "wyślij" may be the beginning of one.
const SETTLE: Duration = Duration::from_millis(1000);
/// A command said twice is two short sentences. A status line that is drawn again is not.
const COMMAND: Duration = Duration::from_millis(2500);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Remark {
    pub id: String,
    /// The person's words.
    pub text: String,
    pub app: String,
    pub window: String,
    /// When it was said, in milliseconds.
    pub at: i64,
    /// Its picture is in the folder of remarks.
    pub picture: bool,
    /// A small picture of the place, JPEG in base64.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb: Option<String>,
}

/// A remark on its way to the agent. `path`: a copy of the picture that outlives the remark.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Taken {
    #[serde(flatten)]
    remark: Remark,
    path: Option<PathBuf>,
    image: Option<String>,
}

/// The remarks of one conversation. `chat` is empty after its session was closed.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Kept {
    chat: String,
    /// The agent's own number of the conversation: a chat that opens again may get another id.
    session: String,
    touched: i64,
    items: Vec<Remark>,
}

pub struct Picture {
    pub jpeg: Vec<u8>,
    pub app: String,
    pub window: String,
    pub pointer: (f64, f64),
}

struct Shot {
    sentence: u64,
    at: i64,
    since: Instant,
    ended: bool,
    picture: Option<Picture>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Command {
    Undo,
    Send,
    End,
}

/// The live conversation that runs now, when it belongs to a session.
struct Live {
    turn: u64,
    chat: String,
    sees: bool,
    /// The assistant speaks: what the microphone hears then is its voice.
    speaking: bool,
    hearing: bool,
    sentence: u64,
    began: Option<Instant>,
    lasted: Duration,
    shots: VecDeque<Shot>,
    /// Counts what was heard, so that only the last words are looked at once they have settled.
    heard: u64,
    done: Option<(Command, u64)>,
}

#[derive(Default)]
struct Inner {
    sets: Vec<Kept>,
    /// On their way to the agent. Not saved: after a crash they are on the list again, and the person decides.
    taken: HashSet<String>,
    live: Option<Live>,
    turns: u64,
}

pub struct Remarks {
    dir: PathBuf,
    inner: Mutex<Inner>,
}

/// Ends the listening together with the conversation.
pub struct Listening {
    app: AppHandle,
    turn: u64,
}

impl Drop for Listening {
    fn drop(&mut self) {
        if let Some(remarks) = self.app.try_state::<Remarks>() {
            remarks.end(self.turn);
        }
    }
}

fn now_ms() -> i64 {
    chrono::Local::now().timestamp_millis()
}

/// One line without control characters, at most `most` characters long.
fn line(text: &str, most: usize) -> String {
    let words: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    words.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(most).collect()
}

/// Only a whole sentence is a command: "skreśl to zdanie w stopce" is a remark.
pub fn command(said: &str) -> Option<Command> {
    let plain: String = said
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'ą' => 'a',
            'ć' => 'c',
            'ę' => 'e',
            'ł' => 'l',
            'ń' => 'n',
            'ó' => 'o',
            'ś' => 's',
            'ź' | 'ż' => 'z',
            c if c.is_alphanumeric() => c,
            _ => ' ',
        })
        .collect();
    match plain.split_whitespace().collect::<Vec<_>>().join(" ").as_str() {
        "skresl to" | "skresl" | "skresl te uwage" | "skresl ostatnia uwage" => Some(Command::Undo),
        "wyslij" | "wyslij uwagi" => Some(Command::Send),
        "koniec" | "koniec rozmowy" => Some(Command::End),
        _ => None,
    }
}

/// The picture with a ring around the pointer, and a small one of the place alone.
fn mark(picture: &Picture) -> Option<(Vec<u8>, String)> {
    let mut image = image::load_from_memory(&picture.jpeg).ok()?.to_rgb8();
    let (w, h) = image.dimensions();
    let (x, y) = (picture.pointer.0 * f64::from(w), picture.pointer.1 * f64::from(h));
    let radius = f64::from(w.max(h)) * 0.018;
    let reach = radius + 4.;
    let around = |at: f64, whole: u32| ((at - reach).max(0.) as u32)..((at + reach) as u32 + 1).min(whole);
    for py in around(y, h) {
        for px in around(x, w) {
            let off = (f64::from(px) - x).hypot(f64::from(py) - y) - radius;
            if off.abs() <= 2. {
                image.put_pixel(px, py, image::Rgb([214, 40, 40]));
            } else if off.abs() <= 4. {
                image.put_pixel(px, py, image::Rgb([255, 255, 255]));
            }
        }
    }
    let jpeg = |image: &image::RgbImage, quality: u8| {
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality).encode_image(image).ok()?;
        Some(out)
    };
    let (cw, ch) = ((w / 3).max(1), (h / 3).max(1));
    let from = |at: f64, part: u32, whole: u32| ((at - f64::from(part) / 2.).max(0.) as u32).min(whole - part);
    let place = image::imageops::crop_imm(&image, from(x, cw, w), from(y, ch, h), cw, ch).to_image();
    let small = image::imageops::thumbnail(&place, 192, (192 * ch / cw).max(1));
    Some((jpeg(&image, 80)?, STANDARD.encode(jpeg(&small, 70)?)))
}

impl Remarks {
    pub fn load(support: &Path) -> Self {
        let dir = support.join("remarks");
        let file = dir.join("remarks.json");
        let mut sets: Vec<Kept> = match fs::read(&file) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|e| {
                eprintln!("remarks: {e}");
                let _ = fs::rename(&file, dir.join("remarks.broken.json"));
                Vec::new()
            }),
            Err(_) => Vec::new(),
        };
        let now = now_ms();
        let mut old = Vec::new();
        sets.retain(|set| {
            let keep = now - set.touched < if set.chat.is_empty() { CLOSED_KEPT_MS } else { KEPT_MS };
            if !keep {
                old.extend(set.items.iter().map(|r| r.id.clone()));
            }
            keep
        });
        let remarks = Self { dir, inner: Mutex::new(Inner { sets, ..Inner::default() }) };
        old.iter().for_each(|id| remarks.forget_picture(id));
        remarks
    }

    /// Not `inner`: the state of Tauri has a method of that name, and it would answer instead.
    fn hold(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn picture(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.jpg"))
    }

    fn forget_picture(&self, id: &str) {
        let _ = fs::remove_file(self.picture(id));
    }

    fn save(&self, inner: &mut Inner) -> Result<(), String> {
        inner.sets.retain(|set| !set.items.is_empty());
        let bytes = serde_json::to_vec(&inner.sets).map_err(|e| e.to_string())?;
        crate::front::storage::write_atomic_private(&self.dir.join("remarks.json"), &bytes)
    }

    /// Keeps a remark for `chat`. Returns how many there are now. `turn`: only while that conversation still runs, so
    /// that nothing comes back to a session that was closed meanwhile.
    pub fn add(&self, chat: &str, text: &str, at: i64, picture: Option<&Picture>, turn: Option<u64>) -> Result<usize, String> {
        let text = line(text, LONGEST);
        if text.is_empty() {
            return Err("Say what the remark is: text is empty".into());
        }
        let marked = picture.and_then(mark);
        let mut inner = self.hold();
        if turn.is_some() && inner.live.as_ref().map(|live| live.turn) != turn {
            return Err(OVER.into());
        }
        let known = inner.sets.iter().find(|set| set.chat == chat).map_or(0, |set| set.items.len());
        if known >= MOST {
            return Err(format!("There are already {MOST} remarks. The person has to send them first."));
        }
        let id = format!("{:032x}", rand::random::<u128>());
        if let Some((jpeg, _)) = &marked {
            crate::front::storage::write_atomic_private(&self.picture(&id), jpeg)?;
        }
        let remark = Remark {
            id: id.clone(),
            text,
            app: picture.map(|p| line(&p.app, LONGEST_TITLE)).unwrap_or_default(),
            window: picture.map(|p| line(&p.window, LONGEST_TITLE)).unwrap_or_default(),
            at,
            picture: marked.is_some(),
            thumb: marked.map(|(_, thumb)| thumb),
        };
        match inner.sets.iter_mut().find(|set| set.chat == chat) {
            Some(set) => {
                set.items.push(remark);
                set.touched = at;
            }
            None => inner.sets.push(Kept { chat: chat.into(), session: String::new(), touched: at, items: vec![remark] }),
        }
        if let Err(e) = self.save(&mut inner) {
            inner.sets.iter_mut().for_each(|set| set.items.retain(|r| r.id != id));
            self.forget_picture(&id);
            return Err(e);
        }
        Ok(known + 1)
    }

    /// The remarks that wait in this conversation. `session`: found by it too, when the chat has another id now.
    pub fn list(&self, chat: &str, session: Option<&str>) -> Vec<Remark> {
        let mut inner = self.hold();
        let session = session.filter(|s| !s.is_empty());
        let live = inner.live.as_ref().map(|live| live.chat.clone());
        if !inner.sets.iter().any(|set| set.chat == chat)
            && let Some(id) = session
            && let Some(set) = inner.sets.iter_mut().find(|set| set.session == id && Some(&set.chat) != live.as_ref())
        {
            set.chat = chat.into();
            let _ = self.save(&mut inner);
        }
        let Some(at) = inner.sets.iter().position(|set| set.chat == chat) else { return Vec::new() };
        if let Some(id) = session
            && inner.sets[at].session != id
        {
            inner.sets[at].session = id.into();
            let _ = self.save(&mut inner);
        }
        // Saving may have moved them.
        let Inner { sets, taken, .. } = &*inner;
        sets.iter()
            .filter(|set| set.chat == chat)
            .flat_map(|set| &set.items)
            .filter(|r| !taken.contains(&r.id))
            .cloned()
            .collect()
    }

    fn delete(&self, inner: &mut Inner, chat: &str, gone: impl Fn(&Remark) -> bool) -> Result<bool, String> {
        let Some(set) = inner.sets.iter_mut().find(|set| set.chat == chat) else { return Ok(false) };
        let (out, stay): (Vec<_>, Vec<_>) = std::mem::take(&mut set.items).into_iter().partition(gone);
        set.items = stay;
        if out.is_empty() {
            return Ok(false);
        }
        // The pictures first: a deleted remark must not leave one, whatever happens to the list.
        for r in &out {
            self.forget_picture(&r.id);
            inner.taken.remove(&r.id);
        }
        self.save(inner)?;
        Ok(true)
    }

    pub fn remove(&self, chat: &str, id: &str) -> Result<bool, String> {
        self.delete(&mut self.hold(), chat, |r| r.id == id)
    }

    pub fn remove_last(&self, chat: &str) -> Result<bool, String> {
        let mut inner = self.hold();
        let Inner { sets, taken, .. } = &*inner;
        let last = sets.iter().find(|set| set.chat == chat).and_then(|set| set.items.iter().rfind(|r| !taken.contains(&r.id)));
        let Some(id) = last.map(|r| r.id.clone()) else { return Ok(false) };
        self.delete(&mut inner, chat, |r| r.id == id)
    }

    /// Gives the remarks to be sent, each of them once: until `settle` nobody else gets them.
    /// `copy`: keeps a picture where the agent can open it later.
    pub fn take(&self, chat: &str, copy: impl Fn(&str) -> Result<PathBuf, String>) -> Vec<Taken> {
        let remarks = self.list(chat, None);
        let mut inner = self.hold();
        let mut out = Vec::new();
        for remark in remarks {
            if !inner.taken.insert(remark.id.clone()) {
                continue;
            }
            let image = remark.picture.then(|| fs::read(self.picture(&remark.id)).ok()).flatten().map(|b| STANDARD.encode(b));
            let path = image.as_deref().and_then(|data| copy(data).ok());
            out.push(Taken { remark: Remark { thumb: None, ..remark }, path, image });
        }
        out
    }

    /// They are in the conversation (`sent`), or go back to the list.
    pub fn settle(&self, chat: &str, ids: &[String], sent: bool) -> Result<(), String> {
        let mut inner = self.hold();
        if sent {
            return self.delete(&mut inner, chat, |r| ids.contains(&r.id)).map(|_| ());
        }
        ids.iter().for_each(|id| {
            inner.taken.remove(id);
        });
        Ok(())
    }

    /// The session was closed. A new one with the same name must not get its remarks; the same conversation, opened
    /// again, finds them by its number.
    pub fn detach(&self, chat: &str) -> Result<(), String> {
        let mut inner = self.hold();
        // The conversation may go on, but it has no session to write to any more.
        if inner.live.as_ref().is_some_and(|live| live.chat == chat) {
            inner.live = None;
        }
        if inner.sets.iter().any(|set| set.chat == chat && set.session.is_empty()) {
            return self.delete(&mut inner, chat, |_| true).map(|_| ());
        }
        let Some(set) = inner.sets.iter_mut().find(|set| set.chat == chat) else { return Ok(()) };
        set.chat = String::new();
        set.touched = now_ms();
        self.save(&mut inner)
    }

    fn begin(&self, chat: &str, sees: bool) -> u64 {
        let mut inner = self.hold();
        inner.turns += 1;
        let turn = inner.turns;
        inner.live = Some(Live {
            turn,
            chat: chat.into(),
            sees,
            speaking: false,
            hearing: false,
            sentence: 0,
            began: None,
            lasted: Duration::ZERO,
            shots: VecDeque::new(),
            heard: 0,
            done: None,
        });
        turn
    }

    fn end(&self, turn: u64) {
        let mut inner = self.hold();
        if inner.live.as_ref().is_some_and(|live| live.turn == turn) {
            inner.live = None;
        }
    }

    /// Whether these words are a command that has not been carried out yet, and for which conversation.
    /// `last`: how many times something had been heard when these words came.
    fn due(&self, said: &str, last: Option<u64>) -> Option<(String, Command)> {
        let command = command(said)?;
        let mut inner = self.hold();
        let live = inner.live.as_mut()?;
        if let Some(last) = last {
            // Only what is settled counts, and the same line on the screen again is nothing new.
            if live.heard != last {
                return None;
            }
            if live.done.is_some_and(|(done, at)| done == command && (at == live.sentence || live.hearing || live.lasted > COMMAND)) {
                return None;
            }
        }
        live.done = Some((command, live.sentence));
        Some((live.chat.clone(), command))
    }
}

/// The live conversation of `chat` begins. It listens until the answer is dropped.
pub fn begin(app: &AppHandle, chat: &str, sees: bool) -> Option<Listening> {
    let turn = app.try_state::<Remarks>()?.begin(chat, sees);
    Some(Listening { app: app.clone(), turn })
}

fn changed(app: &AppHandle, chat: &str) {
    crate::freefall::emit_ui(app, "remarks://changed", json!({ "chat": chat }));
}

/// The words of a remark from the assistant that leads the conversation of `chat`. Returns how many there are now.
pub fn note(app: &AppHandle, chat: &str, text: &str) -> Result<usize, String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    let remarks = app.try_state::<Remarks>().ok_or("Remarks are not ready")?;
    let (turn, sees, shot) = {
        let inner = remarks.hold();
        let live = inner.live.as_ref().filter(|live| live.chat == chat).ok_or(OVER)?;
        let fresh = |shot: &&Shot| shot.picture.is_some() && shot.since.elapsed() < FRESH;
        // The last finished sentence: the person may already be saying the next one.
        let id = live
            .shots
            .iter()
            .rev()
            .filter(fresh)
            .find(|shot| shot.ended)
            .or_else(|| live.shots.iter().rev().find(fresh))
            .map(|shot| shot.sentence);
        // Two remarks in one sentence share the picture, so it stays.
        let shot = live.shots.iter().find(|shot| Some(shot.sentence) == id).and_then(|shot| {
            let p = shot.picture.as_ref()?;
            Some((shot.at, Picture { jpeg: p.jpeg.clone(), app: p.app.clone(), window: p.window.clone(), pointer: p.pointer }))
        });
        (live.turn, live.sees, shot)
    };
    let (at, picture) = match shot {
        Some((at, picture)) => (at, Some(picture)),
        None => (now_ms(), sees.then(|| picture(app)).flatten()),
    };
    let count = remarks.add(chat, text, at, picture.as_ref(), Some(turn))?;
    changed(app, chat);
    Ok(count)
}

fn picture(app: &AppHandle) -> Option<Picture> {
    let seen = crate::screen::look_under_pointer(app).map_err(|e| eprintln!("remarks: {e}")).ok()?;
    Some(Picture { jpeg: seen.jpeg, app: seen.app, window: seen.window, pointer: seen.pointer })
}

/// Whether anybody needs to know when the person speaks.
pub fn listens(app: &AppHandle) -> bool {
    app.try_state::<Remarks>().is_some_and(|remarks| remarks.hold().live.is_some())
}

/// The person has begun a sentence: the picture of this moment, in memory.
pub fn speech_began(app: &AppHandle) {
    let Some(remarks) = app.try_state::<Remarks>() else { return };
    let (turn, sentence) = {
        let mut inner = remarks.hold();
        let Some(live) = inner.live.as_mut() else { return };
        live.hearing = true;
        live.began = Some(Instant::now());
        live.sentence += 1;
        if !live.sees || live.speaking {
            return;
        }
        if live.shots.len() == SHOTS {
            live.shots.pop_front();
        }
        live.shots.push_back(Shot { sentence: live.sentence, at: now_ms(), since: Instant::now(), ended: false, picture: None });
        (live.turn, live.sentence)
    };
    let app = app.clone();
    // The microphone must not wait for the screen.
    let _ = std::thread::Builder::new().name("remark-picture".into()).spawn(move || {
        let Some(taken) = picture(&app) else { return };
        let Some(remarks) = app.try_state::<Remarks>() else { return };
        let mut inner = remarks.hold();
        if let Some(shot) = inner
            .live
            .as_mut()
            .filter(|live| live.turn == turn)
            .and_then(|live| live.shots.iter_mut().find(|shot| shot.sentence == sentence))
        {
            shot.picture = Some(taken);
        }
    });
}

/// The sentence is over. `words`: false for a cough or a knock.
pub fn speech_ended(app: &AppHandle, words: bool) {
    let Some(remarks) = app.try_state::<Remarks>() else { return };
    let mut inner = remarks.hold();
    let Some(live) = inner.live.as_mut() else { return };
    live.hearing = false;
    live.lasted = live.began.take().map(|at| at.elapsed()).unwrap_or_default();
    let sentence = live.sentence;
    if words {
        live.shots.iter_mut().filter(|shot| shot.sentence == sentence).for_each(|shot| shot.ended = true);
    } else {
        live.shots.retain(|shot| shot.sentence != sentence);
    }
}

fn carry_out(app: &AppHandle, chat: &str, command: Command) {
    match command {
        Command::Undo => {
            let gone = app.state::<Remarks>().remove_last(chat);
            if let Err(e) = gone {
                eprintln!("remarks: {e}");
            }
            changed(app, chat);
        }
        Command::Send => crate::freefall::emit_ui(app, "remarks://command", json!({ "chat": chat, "command": "send" })),
        Command::End => crate::freefall::emit_ui(app, "remarks://command", json!({ "chat": chat, "command": "end" })),
    }
}

/// Words of the person as the assistant's program shows them, maybe not all of them yet.
pub fn heard(app: &AppHandle, said: &str) {
    let last = {
        let Some(remarks) = app.try_state::<Remarks>() else { return };
        let mut inner = remarks.hold();
        let Some(live) = inner.live.as_mut() else { return };
        live.heard += 1;
        live.heard
    };
    if command(said).is_none() {
        return;
    }
    let (app, said) = (app.clone(), said.to_string());
    let _ = std::thread::Builder::new().name("remark-command".into()).spawn(move || {
        std::thread::sleep(SETTLE);
        let due = app.try_state::<Remarks>().and_then(|remarks| remarks.due(&said, Some(last)));
        if let Some((chat, command)) = due {
            carry_out(&app, &chat, command);
        }
    });
}

/// Follows the events of the live conversation: who speaks, and what the person said.
pub fn follow(app: &AppHandle, event: &Value) {
    if event["kind"] != "status" || !listens(app) {
        return;
    }
    {
        let remarks = app.state::<Remarks>();
        let mut inner = remarks.hold();
        if let Some(live) = inner.live.as_mut() {
            live.speaking = event["mode"] == "speaking";
        }
    }
    if let Some(said) = event["text"].as_str().and_then(|text| text.strip_prefix("Ty: ")) {
        heard(app, said);
    }
}

fn unlocked(app: &AppHandle) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()
}

#[tauri::command(async)]
pub fn remarks_list(app: AppHandle, chat: String, session: Option<String>) -> Result<Vec<Remark>, String> {
    unlocked(&app)?;
    Ok(app.state::<Remarks>().list(&chat, session.as_deref()))
}

#[tauri::command(async)]
pub fn remarks_remove(app: AppHandle, chat: String, id: String) -> Result<(), String> {
    unlocked(&app)?;
    let gone = app.state::<Remarks>().remove(&chat, &id);
    changed(&app, &chat);
    gone.map(|_| ())
}

#[tauri::command(async)]
pub fn remarks_take(app: AppHandle, chat: String) -> Result<Vec<Taken>, String> {
    unlocked(&app)?;
    let pasted = crate::env::support_dir().join("pasted");
    let taken = app.state::<Remarks>().take(&chat, |data| crate::chat::keep_image(&pasted, data));
    changed(&app, &chat);
    Ok(taken)
}

#[tauri::command(async)]
pub fn remarks_settle(app: AppHandle, chat: String, ids: Vec<String>, sent: bool) -> Result<(), String> {
    let settled = app.state::<Remarks>().settle(&chat, &ids, sent);
    changed(&app, &chat);
    settled
}

#[tauri::command(async)]
pub fn remarks_detach(app: AppHandle, chat: String) -> Result<(), String> {
    app.state::<Remarks>().detach(&chat)
}

/// The local conversation runs in the window, so the window says when it begins (`chat`) and ends. Said again when the
/// person switches the screen on or off: the pictures that waited are gone then.
#[tauri::command(async)]
pub fn remarks_live(app: AppHandle, chat: Option<String>, screen: bool) -> Result<(), String> {
    let remarks = app.state::<Remarks>();
    match chat {
        Some(chat) => {
            unlocked(&app)?;
            remarks.begin(&chat, screen);
        }
        None => remarks.hold().live = None,
    }
    Ok(())
}

/// A whole sentence of the local conversation. True: it was a command, so the assistant does not need it.
#[tauri::command(async)]
pub fn remarks_heard(app: AppHandle, text: String) -> Result<bool, String> {
    unlocked(&app)?;
    let remarks = app.state::<Remarks>();
    // "Send it" with no remark waiting is about the message field (`voice/orders.rs`).
    let chat = remarks.hold().live.as_ref().map(|live| live.chat.clone());
    if command(&text) == Some(Command::Send) && chat.is_some_and(|chat| remarks.list(&chat, None).is_empty()) {
        return Ok(false);
    }
    let Some((chat, command)) = remarks.due(&text, None) else { return Ok(false) };
    carry_out(&app, &chat, command);
    Ok(true)
}

/// The chat that the live conversation was started from.
pub fn chat_of_live(app: &AppHandle) -> Option<String> {
    app.try_state::<Remarks>().and_then(|remarks| remarks.hold().live.as_ref().map(|live| live.chat.clone()))
}

/// The words of the local conversation are known exactly, so its small model only says that they are a remark.
pub fn note_local(app: &AppHandle, said: &str) -> bool {
    chat_of_live(app).is_some_and(|chat| note(app, &chat, said).map_err(|e| eprintln!("remarks: {e}")).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shot() -> Picture {
        let mut jpeg = Vec::new();
        let plain = image::RgbImage::from_pixel(300, 200, image::Rgb([250, 250, 250]));
        image::codecs::jpeg::JpegEncoder::new(&mut jpeg).encode_image(&plain).unwrap();
        Picture { jpeg, app: "Safari".into(), window: "Sklep\nKrzesła".into(), pointer: (0.99, 0.5) }
    }

    fn files(dir: &Path) -> usize {
        fs::read_dir(dir.join("remarks")).unwrap().flatten().filter(|f| f.path().extension().is_some_and(|e| e == "jpg")).count()
    }

    fn words(items: &[Remark]) -> Vec<&str> {
        items.iter().map(|r| r.text.as_str()).collect()
    }

    #[test]
    fn remarks_outlive_a_restart_and_stay_with_their_own_conversation() {
        let dir = tempfile::tempdir().unwrap();
        let remarks = Remarks::load(dir.path());
        assert_eq!(remarks.add("seschat:a", "To jest za małe", now_ms(), Some(&shot()), None), Ok(1));
        assert_eq!(remarks.add("seschat:a", "Tu się rozjechało", now_ms(), None, None), Ok(2));
        assert_eq!(remarks.add("seschat:b", "Inna sesja", now_ms(), Some(&shot()), None), Ok(1));
        assert_eq!(remarks.list("seschat:a", Some("num-a")).len(), 2);

        let again = Remarks::load(dir.path());
        let kept = again.list("seschat:a", None);
        assert_eq!(words(&kept), ["To jest za małe", "Tu się rozjechało"]);
        assert_eq!((kept[0].app.as_str(), kept[0].window.as_str(), kept[0].picture), ("Safari", "Sklep Krzesła", true));
        assert_eq!(words(&again.list("seschat:b", None)), ["Inna sesja"]);

        let turn = again.begin("seschat:a", true);
        // Closed: a new session of that name gets nothing, the same conversation gets them back under a new id.
        again.detach("seschat:a").unwrap();
        assert!(again.list("seschat:a", Some("num-new")).is_empty());
        assert_eq!(again.add("seschat:a", "Za późno", now_ms(), None, Some(turn)), Err(OVER.into()));
        assert_eq!(again.list("loose-7", Some("num-a")).len(), 2);
    }

    #[test]
    fn a_deleted_remark_leaves_no_picture() {
        let dir = tempfile::tempdir().unwrap();
        let remarks = Remarks::load(dir.path());
        for text in ["raz", "dwa", "trzy"] {
            remarks.add("a", text, 1, Some(&shot()), None).unwrap();
        }
        let first = remarks.list("a", None)[0].id.clone();
        assert_eq!(remarks.remove("b", &first), Ok(false), "another conversation cannot delete it");
        assert_eq!(remarks.remove("a", &first), Ok(true));
        assert_eq!(remarks.remove_last("a"), Ok(true));
        assert_eq!(words(&remarks.list("a", None)), ["dwa"]);
        assert_eq!(files(dir.path()), 1);
    }

    #[test]
    fn remarks_are_given_out_once_and_come_back_when_they_were_not_sent() {
        let dir = tempfile::tempdir().unwrap();
        let remarks = Remarks::load(dir.path());
        remarks.add("a", "raz", now_ms(), Some(&shot()), None).unwrap();
        remarks.add("a", "dwa", now_ms(), None, None).unwrap();
        let ids = |taken: &[Taken]| taken.iter().map(|t| t.remark.id.clone()).collect::<Vec<_>>();
        let take = || remarks.take("a", |_| Ok(PathBuf::from("/copy.jpg")));

        let taken = take();
        assert_eq!((taken.len(), taken[0].image.is_some(), taken[1].image.is_some()), (2, true, false));
        assert!(take().is_empty() && remarks.list("a", None).is_empty());
        // Said while the others are on their way: it stays.
        remarks.add("a", "trzy", now_ms(), None, None).unwrap();
        assert_eq!(Remarks::load(dir.path()).list("a", None).len(), 3, "a crash before the message was there loses nothing");

        remarks.settle("a", &ids(&taken), false).unwrap();
        assert_eq!(remarks.list("a", None).len(), 3);
        let taken = take();
        remarks.settle("a", &ids(&taken), true).unwrap();
        assert!(remarks.list("a", None).is_empty() && Remarks::load(dir.path()).list("a", None).is_empty());
        assert_eq!(files(dir.path()), 0);
    }

    #[test]
    fn a_command_is_a_whole_sentence_and_is_carried_out_once() {
        assert_eq!(command("Skreśl to."), Some(Command::Undo));
        assert_eq!(command(" Wyślij! "), Some(Command::Send));
        assert_eq!(command("koniec"), Some(Command::End));
        for remark in ["skreśl to zdanie w stopce", "wyślij to do klienta", "koniec strony jest pusty", ""] {
            assert_eq!(command(remark), None, "{remark}");
        }

        let dir = tempfile::tempdir().unwrap();
        let remarks = Remarks::load(dir.path());
        assert!(remarks.due("skreśl to", None).is_none(), "no conversation runs");
        remarks.begin("a", true);
        let say = |lasted: u64| {
            let mut inner = remarks.hold();
            let live = inner.live.as_mut().unwrap();
            live.sentence += 1;
            live.lasted = Duration::from_millis(lasted);
        };
        let hear = || {
            let mut inner = remarks.hold();
            let live = inner.live.as_mut().unwrap();
            live.heard += 1;
            live.heard
        };
        say(900);
        let first = hear();
        assert_eq!(remarks.due("skreśl to", Some(first)), Some(("a".into(), Command::Undo)));
        let drawn_again = hear();
        assert_eq!(remarks.due("skreśl to", Some(drawn_again)), None);
        say(4000);
        let after_a_remark = hear();
        assert_eq!(remarks.due("skreśl to", Some(after_a_remark)), None, "the old line is still on the screen");
        say(900);
        let second = hear();
        assert_eq!(remarks.due("skreśl to", Some(second)), Some(("a".into(), Command::Undo)));
        let unfinished = hear();
        hear();
        assert_eq!(remarks.due("wyślij", Some(unfinished)), None, "more words came");
    }
}
