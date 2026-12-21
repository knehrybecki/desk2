//! Local wake gating. Ambient transcripts never leave the recognition worker.
use std::time::Duration;

const COMMAND_WINDOW_MS: u64 = 7_000;
const DEFAULT_PHRASE: &str = "hej desk";
/// Common Parakeet v3 Polish/English ASR variants for "hej desk".
const DEFAULT_VARIANTS: &[&str] = &[
    "hejdesk",
    "hey desk",
    "heydesk",
    "hej desku",
    "hej deska",
    "hej dysk",
    "hey desku",
];

#[derive(Debug, PartialEq, Eq)]
pub(super) enum WakeOutcome {
    None,
    /// Wake phrase heard by itself — Desk should acknowledge ("Słucham?") and listen.
    Armed,
    /// Wake phrase + command (or follow-up utterance while armed).
    Command(String),
}

pub(super) fn phrase(raw: Option<&str>) -> Result<String, String> {
    let value = raw.unwrap_or(DEFAULT_PHRASE).split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let count = value.split_whitespace().count();
    if value.chars().count() > 64 || !(1..=4).contains(&count)
        || !value.chars().all(|c| c.is_alphanumeric() || c == ' ')
    {
        return Err("Hasło głosowe musi mieć od jednego do czterech słów, bez znaków specjalnych.".into());
    }
    Ok(value)
}

pub(super) struct WakeGate {
    phrase: String,
    armed_until_ms: Option<u64>,
}

impl WakeGate {
    pub fn new(phrase: String) -> Self { Self { phrase, armed_until_ms: None } }
    pub fn phrase(&self) -> &str { &self.phrase }

    /// Only finals enter here. A wake-only utterance arms one following VAD segment.
    pub fn accept_outcome(&mut self, text: &str, elapsed: Duration) -> WakeOutcome {
        let now = elapsed.as_millis().min(u64::MAX as u128) as u64;
        let addressed = strip_phrase(text, &self.phrase).or_else(|| {
            if self.phrase == DEFAULT_PHRASE {
                DEFAULT_VARIANTS
                    .iter()
                    .find_map(|variant| strip_phrase(text, variant))
            } else {
                None
            }
        });
        if let Some(command) = addressed {
            if command.chars().any(char::is_alphanumeric) {
                self.armed_until_ms = None;
                return WakeOutcome::Command(command.to_string());
            }
            self.armed_until_ms = Some(now.saturating_add(COMMAND_WINDOW_MS));
            return WakeOutcome::Armed;
        }
        let armed = self.armed_until_ms.take().is_some_and(|until| now <= until);
        if armed && text.chars().any(char::is_alphanumeric) {
            WakeOutcome::Command(text.trim().to_string())
        } else {
            WakeOutcome::None
        }
    }

    #[cfg(test)]
    pub fn accept(&mut self, text: &str, elapsed: Duration) -> Option<String> {
        match self.accept_outcome(text, elapsed) {
            WakeOutcome::Command(cmd) => Some(cmd),
            WakeOutcome::Armed | WakeOutcome::None => None,
        }
    }

    pub fn reset(&mut self) { self.armed_until_ms = None; }
}

fn strip_phrase<'a>(raw: &'a str, phrase: &str) -> Option<&'a str> {
    let mut remaining = raw.trim();
    for word in phrase.split_whitespace() {
        remaining = remaining.trim_start_matches(|c: char| c.is_whitespace() || c == ',');
        let end = remaining.find(|c: char| !c.is_alphanumeric()).unwrap_or(remaining.len());
        if remaining[..end].to_lowercase() != word { return None; }
        remaining = &remaining[end..];
    }
    Some(remaining.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, ',' | ':' | '.' | '!' | '?')))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hej_desk_matches_at_start_without_leaking_unaddressed_conversation() {
        let mut gate = WakeGate::new(phrase(None).unwrap());
        for text in ["Cześć, jak się masz?", "Powiedz hej desk, otwórz konta", "hej desktop", "hej deskowanie"] {
            assert_eq!(gate.accept(text, Duration::ZERO), None, "{text}");
        }
        for text in ["Hej desk, otwórz Łódź!", " HEJ, DESK: otwórz Łódź! "] {
            assert_eq!(gate.accept(text, Duration::ZERO), Some("otwórz Łódź!".into()));
        }
    }

    #[test]
    fn accepts_the_default_phrase_as_one_exact_recognizer_token() {
        let mut gate = WakeGate::new(phrase(None).unwrap());
        for text in ["hejdesktop, otwórz ustawienia", "Powiedz hejdesk, otwórz ustawienia"] {
            assert_eq!(gate.accept(text, Duration::ZERO), None, "{text}");
        }
        assert_eq!(gate.accept(" Hejdesk. Otwórz ustawienia.", Duration::ZERO), Some("Otwórz ustawienia.".into()));
        let mut configured = WakeGate::new(phrase(Some("dzień dobry")).unwrap());
        assert_eq!(configured.accept("Hejdesk. Otwórz ustawienia.", Duration::ZERO), None);
    }

    #[test]
    fn split_wake_and_command_expires_and_is_consumed_only_once() {
        let mut gate = WakeGate::new(phrase(None).unwrap());
        assert_eq!(gate.accept("Hej desk!", Duration::ZERO), None);
        assert_eq!(gate.accept("otwórz konta", Duration::from_secs(5)), Some("otwórz konta".into()));
        assert_eq!(gate.accept("otwórz pliki", Duration::from_secs(5)), None);
        assert_eq!(gate.accept("Hej desk!", Duration::from_secs(6)), None);
        assert_eq!(gate.accept("otwórz konta", Duration::from_millis(13_001)), None);
        gate.accept("hej desk", Duration::from_secs(14));
        gate.reset();
        assert_eq!(gate.accept("kawa", Duration::from_secs(15)), None);
        assert_eq!(gate.accept_outcome("Hey desk!", Duration::from_secs(16)), WakeOutcome::Armed);
        assert_eq!(gate.accept("Hej desku, co słychać?", Duration::from_secs(17)), Some("co słychać?".into()));
    }

    #[test]
    fn the_configured_phrase_is_used_and_validated() {
        assert_eq!(phrase(Some("  Dzień   dobry  ")).unwrap(), "dzień dobry");
        for raw in ["", "...", "one two three four five", "hej desk; kill", &"a".repeat(65)] {
            assert!(phrase(Some(raw)).is_err(), "{raw}");
        }
        let mut gate = WakeGate::new(phrase(Some("dzień dobry")).unwrap());
        assert_eq!(gate.accept("hej desk, konta", Duration::ZERO), None);
        assert_eq!(gate.accept("Dzień dobry, konta", Duration::ZERO), Some("konta".into()));
    }
}
