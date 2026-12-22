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
        .find(|l| l.contains("Call · "))?;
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
pub fn trouble(screen: &str) -> Option<&'static str> {
    const REASONS: [(&str, &str); 12] = [
        ("needs a claude.ai login", "Rozmowa z Claude wymaga zalogowania na konto claude.ai."),
        ("Your login has expired", "Logowanie Claude wygasło. Uruchom w terminalu: claude auth login."),
        ("Voice mode is turned off", "Administrator konta Claude wyłączył rozmowy głosowe."),
        ("No microphone found", "Claude nie widzi mikrofonu."),
        ("No speaker found", "Claude nie widzi głośnika."),
        ("can't use the microphone", "Claude nie ma zgody na mikrofon. Włącz ją w Ustawieniach systemowych → Prywatność i bezpieczeństwo → Mikrofon."),
        ("Couldn't open the microphone", "Nie udało się włączyć mikrofonu lub głośnika."),
        ("The voice service is busy", "Usługa głosowa Claude jest zajęta. Spróbuj za chwilę."),
        ("Call ended after a long silence", "Claude rozłączył się po dłuższej ciszy."),
        ("Voice calls", "Rozmowy głosowe Claude nie są dostępne na tym koncie lub komputerze."),
        ("Couldn't start the call", "Nie udało się połączyć z Claude. Sprawdź internet."),
        ("Call ended", "Połączenie z Claude zostało przerwane."),
    ];
    // The newest message counts: an earlier call in the same window may have ended badly too.
    screen.lines().rev().find_map(|line| {
        let line = line.trim_start().strip_prefix('⎿').unwrap_or(line);
        REASONS.iter().find(|(words, _)| line.contains(words)).map(|(_, reason)| *reason)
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
        assert!(trouble("  ⎿  Voice calls aren't available yet.").unwrap().contains("nie są dostępne"));
        assert!(trouble("Claude Code can't use the microphone. Allow it in system settings.").unwrap().contains("zgody na mikrofon"));
        assert!(trouble("Call ended because the conversation got too long.\n  ⎿  Call ended after a long silence.").unwrap().contains("ciszy"));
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
