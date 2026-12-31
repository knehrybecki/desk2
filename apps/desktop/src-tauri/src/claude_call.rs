//! Claude Code's own spoken conversation (`/voice call`): Claude listens and speaks by itself, and passes what it is
//! asked to do to the session. Desk reads the state from the line under the composer and the words from the
//! transcript. The program tells neither in another way.

use serde_json::Value;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const START: &str = "/voice call";
/// Ctrl+X, then a letter: works also while Claude works, and leaves the composer alone.
pub const MUTE_KEYS: [&str; 2] = ["C-x", "m"];
pub const HANG_UP_KEYS: [&str; 2] = ["C-x", "h"];
/// Signing in and opening the microphone took about 2.5 s when tried.
pub const CONNECT_LIMIT: Duration = Duration::from_secs(20);
/// Said by Desk once Claude listens: a call begins in silence, so nobody would know that they can speak.
pub const READY: &str = "Słucham.";
/// Typed into the session as the call begins. The model that speaks takes the language from what it hears first, and one
/// short word ("Siemano") made it answer in English; Claude Code has no setting for that.
pub const IN_POLISH: &str = "Rozmawiamy wyłącznie po polsku, od pierwszego słowa, także wtedy, gdy powiem coś krótkiego albo niewyraźnego. Na to nie odpowiadaj głosem, napisz tylko: OK";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Connecting,
    Listening,
    Thinking,
    Speaking,
    Muted,
}
impl Phase {
    /// `LiveMode` of the page.
    pub fn mode(self) -> &'static str {
        match self {
            Self::Connecting | Self::Thinking => "thinking",
            Self::Listening => "listening",
            Self::Speaking => "speaking",
            Self::Muted => "muted",
        }
    }
}

/// What stands in the composer now: the last line with its prompt sign.
pub fn composer(screen: &str) -> Option<&str> {
    screen.lines().rev().find_map(|l| l.trim_start().strip_prefix('❯')).map(str::trim)
}

/// The state of the call, from `✔ Call · listening · ctrl+x m to mute · ctrl+x h to hang up`. None: no call.
pub fn phase(screen: &str) -> Option<Phase> {
    // Only below the composer: the same words may stand in the conversation.
    // In a narrow tile the end of it, with the keys, is cut off.
    let line = screen
        .lines()
        .rev()
        .filter(|l| !l.trim().is_empty())
        .take_while(|l| !l.trim_start().starts_with(['❯', '─']))
        .take(4)
        .find(|l| l.contains("Call · ") || l.trim_start().starts_with("◯ Call muted"))?;
    if line.trim_start().starts_with("◯ Call muted") {
        return Some(Phase::Muted);
    }
    let state = line.split("Call · ").nth(1)?.split('·').next()?.trim().to_lowercase();
    Some(match state.trim_end_matches('…') {
        "connecting" | "reconnecting" => Phase::Connecting,
        "listening" => Phase::Listening,
        "speaking" => Phase::Speaking,
        "muted" => Phase::Muted,
        _ => Phase::Thinking,
    })
}

/// Why there is no call (any more), for the person. None: the screen says nothing about it.
/// Matches only Claude Code program status lines (`⎿ ...`) or full program diagnostic sentences,
/// never ordinary conversation lines (`●`, `❯`, or prose discussing API limits or tools).
pub fn trouble(screen: &str) -> Option<&'static str> {
    problem(screen).map(Problem::message)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Problem {
    NoCalls,
    Other(&'static str),
}

impl Problem {
    pub fn message(self) -> &'static str {
        match self {
            Self::NoCalls => tr!("Rozmowy głosowe są niedostępne na tym koncie lub komputerze.", "Voice calls are unavailable on this account or computer."),
            Self::Other(text) => text,
        }
    }
}

pub fn problem(screen: &str) -> Option<Problem> {
    // Look only at CLI diagnostics. A typed question or a quoted error is not a failure.
    screen.lines().rev().find_map(|raw| {
        let line = raw.trim_start();
        if line.is_empty() || line.starts_with(['●', '❯']) {
            return None;
        }
        let status = line.starts_with('⎿');
        let line = line.trim_start_matches(['⎿', '∷']).trim_start().to_ascii_lowercase();
        let starts = |prefixes: &[&str]| prefixes.iter().any(|p| line.starts_with(*p));
        let mentions = |words: &str| status && line.contains(words);
        let reason = if starts(&["voice mode needs a claude.ai login"]) || mentions("needs a claude.ai login") {
            tr!("Rozmowa z Claude wymaga zalogowania na konto claude.ai.", "Sign in to claude.ai for voice calls.")
        } else if line.starts_with("your login has expired") {
            tr!("Logowanie Claude wygasło. Zaloguj się ponownie.", "Your Claude login expired. Sign in again.")
        } else if line.starts_with("voice mode is turned off") {
            tr!("Administrator konta Claude wyłączył rozmowy głosowe.", "The Claude administrator disabled voice mode.")
        } else if line.starts_with("no microphone found") {
            tr!("Claude nie widzi mikrofonu.", "Claude cannot find a microphone.")
        } else if line.starts_with("no speaker found") {
            tr!("Claude nie widzi głośnika.", "Claude cannot find a speaker.")
        } else if starts(&["claude code can't use the microphone", "microphone access is denied"]) || mentions("can't use the microphone") {
            if cfg!(target_os = "macos") {
                tr!("Claude nie ma zgody na mikrofon. Włącz ją w Ustawieniach systemowych → Prywatność i bezpieczeństwo → Mikrofon.", "Allow Claude to use the microphone in System Settings → Privacy & Security → Microphone.")
            } else if cfg!(windows) {
                tr!("Claude nie ma zgody na mikrofon. Włącz ją w Ustawieniach Windows → Prywatność i zabezpieczenia → Mikrofon.", "Allow Claude to use the microphone in Windows Settings → Privacy & security → Microphone.")
            } else {
                tr!("Claude nie ma zgody na mikrofon. Sprawdź ustawienia mikrofonu (PipeWire / PulseAudio).", "Claude cannot access the microphone. Check your PipeWire or PulseAudio microphone settings.")
            }
        } else if line.starts_with("no audio detected from microphone") {
            tr!("Claude nie ma zgody na mikrofon lub mikrofon jest wyciszony.", "Check microphone access and make sure the microphone is unmuted.")
        } else if line.starts_with("couldn't open the microphone") {
            tr!("Nie udało się włączyć mikrofonu lub głośnika.", "Could not open the microphone or speaker.")
        } else if line.starts_with("no audio recording tool found") || mentions("please install sox") {
            if cfg!(target_os = "macos") {
                tr!("Claude wymaga narzędzia SoX do nagrywania głosu (brew install sox).", "Claude needs SoX to record audio (brew install sox).")
            } else if cfg!(windows) {
                tr!("Claude wymaga narzędzia SoX do nagrywania głosu (zainstaluj SoX i dodaj do PATH).", "Claude needs SoX to record audio (install SoX and add it to PATH).")
            } else {
                tr!("Claude wymaga narzędzia SoX do nagrywania głosu (sudo apt install sox).", "Claude needs SoX to record audio (sudo apt install sox).")
            }
        } else if starts(&["you've hit your limit", "you've hit your usage limit", "rate limit reached"]) || mentions("usage limit") || mentions("rate limit") {
            tr!("Skończył się limit konta Claude.", "The Claude account has reached its usage limit.")
        } else if line.starts_with("the voice service is busy") {
            tr!("Usługa głosowa Claude jest zajęta. Spróbuj za chwilę.", "Claude voice is busy. Try again shortly.")
        } else if line.starts_with("call ended after a long silence") {
            tr!("Claude rozłączył się po dłuższej ciszy.", "Claude hung up after a long silence.")
        } else if starts(&["couldn't start the call", "voice connection failed", "failed to start the call", "couldn't connect to the voice service"]) {
            tr!("Nie udało się połączyć z Claude. Sprawdź internet.", "Could not connect to Claude. Check your internet connection.")
        } else if starts(&["voice mode is not available", "voice calls aren't available", "voice calls are not available",
            "voice calls are unavailable", "voice calls are not supported", "unknown skill: voice", "unknown command: /voice",
            "unknown slash command: /voice", "unknown command: voice", "usage: /voice "]) {
            return Some(Problem::NoCalls);
        } else if line.starts_with("call ended") || mentions("call ended") {
            tr!("Połączenie z Claude zostało przerwane.", "The Claude call was interrupted.")
        } else {
            return None;
        };
        Some(Problem::Other(reason))
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Said {
    Person(String),
    Claude(String),
    /// Written by the session itself: Claude does not read this aloud when the question was typed.
    Written(String),
    TurnEnd,
}

/// One line of the transcript.
pub fn said(line: &str) -> Option<Said> {
    let v: Value = serde_json::from_str(line).ok()?;
    if v["isSidechain"] == true {
        return None;
    }
    if v["type"] == "assistant" {
        let text: Vec<_> = v["message"]["content"].as_array()?.iter().filter_map(|b| b["text"].as_str()).collect();
        return (!text.is_empty()).then(|| Said::Written(text.join("\n")));
    }
    match v["subtype"].as_str()? {
        "turn_duration" => Some(Said::TurnEnd),
        "voice_call_talk" if v["origin"]["kind"] == "voice-call" => {
            let talk = v["content"].as_str()?.split_once('\n')?.1.trim();
            if let Some(words) = talk.strip_prefix("User (voice):") {
                Some(Said::Person(words.trim().into()))
            } else {
                talk.strip_prefix("Claude (voice):").map(|words| Said::Claude(words.trim().into()))
            }
        }
        _ => None,
    }
}

/// `<config>/projects/<folder>/<id>.jsonl`. The name of the folder is Claude Code's own business.
pub fn transcript(config: &Path, id: &str) -> Option<PathBuf> {
    let name = format!("{id}.jsonl");
    std::fs::read_dir(config.join("projects")).ok()?.flatten().map(|dir| dir.path().join(&name)).find(|p| p.is_file())
}

/// Reads what was added to a transcript, whole lines only.
#[derive(Default)]
pub struct Tail {
    pos: u64,
    rest: Vec<u8>,
}
impl Tail {
    pub fn from_end(path: &Path) -> Self {
        Self { pos: std::fs::metadata(path).map_or(0, |m| m.len()), rest: Vec::new() }
    }

    pub fn read(&mut self, path: &Path) -> Vec<Said> {
        let Ok(mut file) = std::fs::File::open(path) else { return Vec::new() };
        if file.seek(SeekFrom::Start(self.pos)).is_err() {
            return Vec::new();
        }
        let before = self.rest.len();
        let _ = file.take(4 * 1024 * 1024).read_to_end(&mut self.rest);
        self.pos += (self.rest.len() - before) as u64;
        let Some(end) = self.rest.iter().rposition(|b| *b == b'\n') else { return Vec::new() };
        let done: Vec<u8> = self.rest.drain(..=end).collect();
        String::from_utf8_lossy(&done).lines().filter_map(said).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(footer: &str) -> String {
        format!("❯ /voice call\n  ⎿  Started a call with Claude.\n──────────\n❯ \n──────────\n  Opus 5.6 | desk\n  ⏵⏵ auto mode on (shift+tab to cycle)\n{footer}\n\n\n")
    }

    #[test]
    fn the_line_under_the_composer_tells_the_state() {
        let at = |state: &str| phase(&screen(&format!("  ✔ Call · {state} · ctrl+x m to mute · ctrl+x h to hang up")));
        assert_eq!(at("connecting…"), Some(Phase::Connecting));
        assert_eq!(at("listening"), Some(Phase::Listening));
        assert_eq!(at("speaking"), Some(Phase::Speaking));
        assert_eq!(at("muted"), Some(Phase::Muted));
        assert_eq!(phase(&screen("  ◯ Call muted · ctrl+x m to unmute · ctrl+x h to hang up")), Some(Phase::Muted));
        assert_eq!(at("working on it"), Some(Phase::Thinking));
        // "Started a call" comes before the call can hear anything.
        assert_eq!(phase(&screen("")), None);
        assert_eq!(phase(&screen("  ✔ Call · listening · ctr…")), Some(Phase::Listening));
        assert_eq!(composer(&screen("")), Some(""));
        assert_eq!(composer("❯ /voice call\n ⎿ x\n──\n❯ mój szkic/voice call\n──\n  Opus"), Some("mój szkic/voice call"));
        let quoted = format!("● ✔ Call · listening · ctrl+x h to hang up\n{}", screen(""));
        assert_eq!(phase(&quoted), None);
    }

    #[test]
    fn says_why_there_is_no_call() {
        assert_eq!(trouble(&screen("")), None);
        assert!(trouble("  ⎿  Voice calls aren't available yet.").unwrap().contains("niedostępne"));
        assert!(trouble("Claude Code can't use the microphone. Allow it in system settings.").unwrap().contains("zgody na mikrofon"));
        assert!(trouble("Microphone access is denied.").unwrap().contains("zgody na mikrofon"));
        assert!(trouble("  ⎿  You've hit your usage limit.").unwrap().contains("limit"));
        assert!(trouble("You've hit your limit · resets 3pm").unwrap().contains("limit"));
        assert!(trouble("  ⎿  Rate limit reached.").unwrap().contains("limit"));
        assert!(trouble("No audio recording tool found. Please install sox.").unwrap().contains("SoX"));
        assert!(trouble("  ⎿  Please install sox to record audio.").unwrap().contains("SoX"));
        assert!(trouble("Call ended because the conversation got too long.\n  ⎿  Call ended after a long silence.").unwrap().contains("ciszy"));
        for text in ["Voice calls aren't available yet.", "∷ Unknown command: /voice\n∷ Args from unknown skill: call", "⎿ Voice calls are not supported on your account."] {
            assert_eq!(problem(text), Some(Problem::NoCalls));
        }
        assert!(matches!(problem("You've hit your usage limit."), Some(Problem::Other(_))));
        assert!(matches!(problem("Microphone access is denied."), Some(Problem::Other(_))));
        assert_eq!(problem("⎿ Voice calls need a microphone"), None);

        // Ordinary conversation text mentioning rate limits or tools must NOT end the call.
        assert_eq!(trouble("● Obsłużymy błąd rate limit i usage limit w kliencie HTTP."), None);
        assert_eq!(trouble("❯ Jak obsłużyć rate limit i kiedy warto install sox w CI?"), None);
        assert_eq!(trouble("  When the API returns a rate limit or usage limit error, retry later."), None);
        assert_eq!(trouble("  If users hit your limit in the app, show a friendly message."), None);
        assert_eq!(trouble("  We can install sox in the container for audio tests."), None);
    }

    #[test]
    fn the_transcript_tells_who_said_what() {
        let talk = |words: &str| {
            serde_json::json!({"type":"system","subtype":"voice_call_talk","origin":{"kind":"voice-call"},
                "content":format!("[TALK FROM A VOICE CALL - NOT USER INPUT]\n{words}")}).to_string()
        };
        assert_eq!(said(&talk("User (voice): Zrób testy.")), Some(Said::Person("Zrób testy.".into())));
        assert_eq!(said(&talk("Claude (voice): Już robię.\nChwila.")), Some(Said::Claude("Już robię.\nChwila.".into())));
        let own = |v: Value| said(&v.to_string());
        assert_eq!(own(serde_json::json!({"type":"assistant","message":{"content":[{"type":"text","text":"OK"}]}})), Some(Said::Written("OK".into())));
        assert_eq!(own(serde_json::json!({"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"}]}})), None);
        assert_eq!(own(serde_json::json!({"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"x"}]}})), None);
        assert_eq!(own(serde_json::json!({"type":"system","subtype":"turn_duration"})), Some(Said::TurnEnd));
        // The same words typed by the person are no talk.
        assert_eq!(own(serde_json::json!({"type":"user","message":{"content":"User (voice): x"}})), None);
    }

    #[test]
    fn a_line_still_being_written_waits() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("projects/-tmp-x");
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("abc.jsonl");
        let line = r#"{"type":"system","subtype":"turn_duration","who":"ż"}"#;
        std::fs::write(&path, format!("{line}\n{}", &line[..20])).unwrap();
        assert_eq!(transcript(dir.path(), "abc"), Some(path.clone()));
        assert_eq!(transcript(dir.path(), "other"), None);
        let mut tail = Tail::default();
        assert_eq!(tail.read(&path), [Said::TurnEnd]);
        std::fs::write(&path, format!("{line}\n{line}\n")).unwrap();
        assert_eq!(tail.read(&path), [Said::TurnEnd]);
        assert_eq!(Tail::from_end(&path).read(&path), []);
    }
}
