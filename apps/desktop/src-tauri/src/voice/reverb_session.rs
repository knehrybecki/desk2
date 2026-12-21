//! One local helper per TTS worker. Audio files are generation-scoped and private.
use super::tts::{SpeakCommand, kill_process_tree};
use serde::Deserialize;
use std::{io::{BufRead, BufReader, Read, Write}, path::{Path, PathBuf}, process::{Child, ChildStdin, Command, Stdio}, sync::{Arc, Mutex, mpsc}, thread, time::{Duration, Instant}};

const IDLE: Duration = Duration::from_secs(5 * 60);
const TIMEOUT: Duration = Duration::from_secs(120);

pub(super) fn sentences(text: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut begin = 0;
    let mut boundary = 0;
    for (index, character) in text.char_indices() {
        if character.is_whitespace() { boundary = index; }
        let next = index + character.len_utf8();
        let sentence = matches!(character, '.' | '?' | '!' | '\n')
            && (next == text.len() || text[next..].starts_with(char::is_whitespace));
        if sentence || next - begin >= 680 {
            let end = if sentence { next } else if boundary > begin { boundary } else { next };
            let chunk = text[begin..end].trim();
            if !chunk.is_empty() { result.push(chunk.to_string()); }
            begin = end; boundary = end;
        }
    }
    if !text[begin..].trim().is_empty() { result.push(text[begin..].trim().into()); }
    result
}

#[derive(Default)]
struct Idle { last: Option<Duration> }
impl Idle {
    fn used(&mut self, now: Duration) { self.last = Some(now); }
    fn unload_due(&mut self, now: Duration) -> bool {
        if self.last.is_some_and(|last| now.saturating_sub(last) >= IDLE) { self.last = None; true } else { false }
    }
}

#[derive(Deserialize, Debug)]
struct Reply { id: u64, state: String, #[serde(default)] file: Option<String>, #[serde(default)] message: Option<String> }
trait Helper {
    fn request(&mut self, id: u64, text: &str) -> Result<(), String>;
    fn poll(&mut self) -> Result<Option<Reply>, String>;
    fn cancel(&mut self);
    fn remove(&self, file: &str);
}

fn stream(helper: &mut impl Helper, text: &str, next_id: &mut u64, current: impl Fn() -> bool,
    mut play: impl FnMut(&str) -> Result<(), String>) -> Result<(), String> {
    let mut chunks = sentences(text).into_iter();
    let Some(first) = chunks.next() else { return Ok(()); };
    if !current() { return Ok(()); }
    *next_id += 1;
    let mut waiting = *next_id;
    helper.request(waiting, &first)?;
    let mut started = Instant::now();
    loop {
        if !current() { helper.cancel(); return Ok(()); }
        if started.elapsed() > TIMEOUT { helper.cancel(); return Err("Przekroczono limit czasu lokalnego Reverb".into()); }
        let Some(reply) = helper.poll()? else { continue; };
        if reply.id != waiting {
            if let Some(file) = reply.file { helper.remove(&file); }
            if reply.id == 0 && reply.state == "error" { return Err(reply.message.unwrap_or_default()); }
            continue;
        }
        if reply.state == "error" { helper.cancel(); return Err(reply.message.unwrap_or_else(|| "Reverb nie wygenerował głosu".into())); }
        if reply.state == "cancelled" { return Ok(()); }
        let Some(file) = reply.file.filter(|_| reply.state == "ready") else { continue; };
        if !current() { helper.remove(&file); helper.cancel(); return Ok(()); }
        // Only one sentence is prefetched while the first is already playing.
        let next = chunks.next();
        if let Some(next) = &next { *next_id += 1; waiting = *next_id; helper.request(waiting, next)?; }
        let result = play(&file);
        helper.remove(&file);
        if result.is_err() { helper.cancel(); }
        result?;
        if !current() { helper.cancel(); return Ok(()); }
        if next.is_none() { return Ok(()); }
        started = Instant::now();
    }
}

#[derive(Default)]
pub(super) struct Control { pipe: Mutex<Option<ChildStdin>> }
impl Control {
    fn send(&self, value: serde_json::Value) -> Result<(), String> {
        let mut pipe = self.pipe.lock().unwrap();
        let pipe = pipe.as_mut().ok_or("Pomocnik Reverb nie działa")?;
        let line = format!("{value}\n");
        pipe.write_all(line.as_bytes()).and_then(|_| pipe.flush()).map_err(|e| e.to_string())
    }
    pub(super) fn cancel(&self) { let _ = self.send(serde_json::json!({"op":"cancel"})); }
}

struct Process {
    child: Option<Child>, control: Arc<Control>, replies: mpsc::Receiver<Reply>, audio: tempfile::TempDir,
}
impl Process {
    fn start(spec: &SpeakCommand, control: Arc<Control>) -> Result<Self, String> {
        let audio = tempfile::Builder::new().prefix("desk-reverb-").tempdir().map_err(|e| e.to_string())?;
        let mut command = Command::new(&spec.program);
        command.args(spec.args.iter().filter(|a| a.as_str() != "--stdin"))
            .arg("--serve").arg("--output-dir").arg(audio.path())
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(unix)] { use std::os::unix::process::CommandExt; command.process_group(0); }
        #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x0800_0000); }
        let mut child = command.spawn().map_err(|e| format!("Nie udało się uruchomić Reverb: {e}"))?;
        let output = child.stdout.take().ok_or("Brak kanału audio Reverb")?;
        *control.pipe.lock().unwrap() = child.stdin.take();
        let (sender, replies) = mpsc::sync_channel(8);
        thread::Builder::new().name("reverb-output".into()).spawn(move || {
            let mut reader = BufReader::new(output); let mut line = Vec::new();
            loop {
                line.clear();
                // Bounded protocol frames; stdout never transports model logs or raw audio.
                let result = reader.by_ref().take(4097).read_until(b'\n', &mut line);
                if !matches!(result, Ok(1..)) || line.len() > 4096 || line.last() != Some(&b'\n') { break; }
                let Ok(reply) = serde_json::from_slice::<Reply>(&line) else { break; };
                if sender.send(reply).is_err() { return; }
            }
        }).map_err(|e| e.to_string())?;
        Ok(Self { child: Some(child), control, replies, audio })
    }
    fn path(&self, file: &str) -> Option<PathBuf> {
        let id = file.strip_suffix(".wav")?;
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) { return None; }
        Some(self.audio.path().join(file))
    }
    fn discard_buffered(&self) {
        while let Ok(reply) = self.replies.try_recv() {
            if let Some(file) = reply.file { self.remove(&file); }
        }
    }
}
impl Helper for Process {
    fn request(&mut self, id: u64, text: &str) -> Result<(), String> {
        self.control.send(serde_json::json!({"op":"speak", "id": id, "text":text}))
    }
    fn poll(&mut self) -> Result<Option<Reply>, String> {
        match self.replies.recv_timeout(Duration::from_millis(25)) {
            Ok(reply) => {
                if let Some(file) = &reply.file {
                    let path = self.path(file).ok_or("Nieprawidłowy plik audio Reverb")?;
                    let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
                    if !meta.is_file() || meta.len() < 44 || meta.len() > 64 * 1024 * 1024 { return Err("Nieprawidłowy plik audio Reverb".into()); }
                }
                Ok(Some(reply))
            },
            Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
            Err(_) => Err("Pomocnik Reverb zakończył pracę".into()),
        }
    }
    fn cancel(&mut self) { self.control.cancel(); }
    fn remove(&self, file: &str) { if let Some(path) = self.path(file) { let _ = std::fs::remove_file(path); } }
}
impl Drop for Process {
    fn drop(&mut self) {
        self.control.pipe.lock().unwrap().take();
        if let Some(child) = self.child.take() { kill_process_tree(child); }
    }
}

pub(super) struct Session { process: Option<Process>, control: Arc<Control>, idle: Idle, origin: Instant, next_id: u64 }
impl Session {
    pub(super) fn new(control: Arc<Control>) -> Self {
        Self { process: None, control, idle: Idle::default(), origin: Instant::now(), next_id: 0 }
    }
    pub(super) fn idle(&mut self) {
        // A cancelled GPU chunk may finish after stop(); it can never play later.
        if let Some(process) = &self.process { process.discard_buffered(); }
        if self.idle.unload_due(self.origin.elapsed()) {
            if self.control.send(serde_json::json!({"op":"unload"})).is_err() { self.process.take(); }
        }
    }
    pub(super) fn speak(&mut self, spec: &SpeakCommand, current: impl Fn() -> bool, mut play: impl FnMut(&Path) -> Result<(), String>) -> Result<(), String> {
        if !current() { return Ok(()); }
        if self.process.is_none() { self.process = Some(Process::start(spec, self.control.clone())?); }
        let process = self.process.as_mut().unwrap();
        let directory = process.audio.path().to_path_buf();
        let result = stream(process, spec.stdin.as_deref().unwrap_or_default(), &mut self.next_id, current, |file| play(&directory.join(file)));
        self.idle.used(self.origin.elapsed());
        if result.is_err() { self.process.take(); }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::{Cell, RefCell}, collections::VecDeque, rc::Rc};
    struct Fake {
        log: Rc<RefCell<Vec<String>>>, replies: VecDeque<Reply>, cancel: bool,
    }
    impl Helper for Fake {
        fn request(&mut self, id: u64, text: &str) -> Result<(), String> {
            self.log.borrow_mut().push(format!("generate:{text}"));
            self.replies.push_back(Reply { id, state: "ready".into(), file: Some(id.to_string()), message: None }); Ok(())
        }
        fn poll(&mut self) -> Result<Option<Reply>, String> { Ok(self.replies.pop_front()) }
        fn cancel(&mut self) { self.cancel = true; self.log.borrow_mut().push("cancel, not kill".into()); }
        fn remove(&self, file: &str) { self.log.borrow_mut().push(format!("remove:{file}")); }
    }
    fn fake() -> Fake { Fake { log: Rc::new(RefCell::new(vec![])), replies: VecDeque::new(), cancel: false } }
    #[test]
    fn sentences_play_before_the_whole_paragraph_and_reuse_the_same_helper() {
        let mut helper = fake(); let log = helper.log.clone(); let mut id = 0;
        stream(&mut helper, "Pierwsze zdanie. Drugie zdanie! Trzecie?", &mut id, || true, |file| {
            log.borrow_mut().push(format!("play:{file}")); Ok(())
        }).unwrap();
        let before = helper.log.borrow().clone();
        let first = before.iter().position(|v| v == "play:1").unwrap();
        let last = before.iter().position(|v| v == "generate:Trzecie?").unwrap();
        assert!(first < last);
        stream(&mut helper, "Kolejna wypowiedź.", &mut id, || true, |_| Ok(())).unwrap();
        assert_eq!(id, 4);
    }
    #[test]
    fn speech_interrupt_drops_buffer_and_stale_audio_without_killing_helper() {
        let mut helper = fake(); let active = Cell::new(true); let plays = Cell::new(0); let mut id = 0;
        stream(&mut helper, "Pierwsze. Drugie. Trzecie.", &mut id, || active.get(), |_| {
            plays.set(plays.get() + 1); active.set(false); Ok(())
        }).unwrap();
        assert_eq!(plays.get(), 1); assert!(helper.cancel);
        active.set(true);
        stream(&mut helper, "Nowa odpowiedź.", &mut id, || active.get(), |file| {
            assert_ne!(file, "2"); plays.set(plays.get() + 1); Ok(())
        }).unwrap();
        assert_eq!(plays.get(), 2);
        assert!(helper.log.borrow().contains(&"remove:2".into()));
    }
    #[test]
    fn fake_clock_unloads_once_at_five_minutes_and_rearms_after_use() {
        let mut idle = Idle::default(); idle.used(Duration::ZERO);
        assert!(!idle.unload_due(IDLE - Duration::from_millis(1)));
        assert!(idle.unload_due(IDLE));
        assert!(!idle.unload_due(IDLE * 2));
        idle.used(IDLE * 2); assert!(!idle.unload_due(IDLE * 2)); assert!(idle.unload_due(IDLE * 3));
    }
    #[test]
    fn chunk_boundaries_keep_unicode_and_do_not_split_decimal_numbers() {
        assert_eq!(sentences("Cena 12.50 zł. Hej desk!\nCo dalej?"), ["Cena 12.50 zł.", "Hej desk!", "Co dalej?"]);
        let text = "ą ".repeat(1500);
        let chunks = sentences(&text);
        assert!(chunks.len() > 1 && chunks.iter().all(|s| s.len() <= 700));
        assert_eq!(chunks.join(" "), text.trim());
    }

    #[test]
    #[ignore = "requires explicit local helper/models; synthesizes fixture WAV only, never plays"]
    fn real_helper_rust_protocol_reuses_process_and_sink_discards_interrupted_chunks() {
        let helper = std::env::var("DESK_REVERB_TEST_HELPER").expect("explicit helper fixture");
        let models = std::env::var("DESK_REVERB_TEST_MODELS").expect("explicit model fixture");
        let control = Arc::new(Control::default());
        let mut session = Session::new(control.clone());
        let command = |text| super::super::tts::build_reverb_command(Path::new(&helper), Path::new(&models), text);
        let active = Cell::new(true); let plays = Cell::new(0);
        session.speak(&command("Pierwsze zdanie. Stare drugie zdanie."), || active.get(), |file| {
            let bytes = std::fs::read(file).unwrap(); assert_eq!(&bytes[..4], b"RIFF");
            plays.set(plays.get() + 1); active.set(false); control.cancel(); Ok(())
        }).unwrap();
        let pid = session.process.as_ref().unwrap().child.as_ref().unwrap().id();
        assert_eq!(plays.get(), 1);
        active.set(true);
        session.speak(&command("Nowa odpowiedź."), || active.get(), |file| {
            assert_ne!(file.file_stem().unwrap(), "2"); plays.set(plays.get() + 1); Ok(())
        }).unwrap();
        assert_eq!(session.process.as_ref().unwrap().child.as_ref().unwrap().id(), pid);
        assert_eq!(plays.get(), 2);
        session.idle();
        assert_eq!(std::fs::read_dir(session.process.as_ref().unwrap().audio.path()).unwrap().count(), 0);
    }
}
